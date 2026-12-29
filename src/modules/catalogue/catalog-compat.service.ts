import {
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  MasterProduct,
  MasterProductDocument,
} from "./schemas/master-product.schema";
import {
  StoreProduct,
  StoreProductDocument,
} from "./schemas/store-product.schema";
import { Variant, VariantDocument } from "./schemas/variant.schema";
import { Brand, BrandDocument } from "./schemas/brand.schema";
import { Category, CategoryDocument } from "./schemas/category.schema";
import {
  StockItemPrice,
  StockItemPriceDocument,
} from "../pricing/schemas/stock-item-price.schema";
import {
  StockLevel,
  StockLevelDocument,
} from "../inventory/schemas/stock-level.schema";
import {
  StockMovement,
  StockMovementDocument,
} from "../inventory/schemas/stock-movement.schema";
import {
  Country,
  CountryDocument,
} from "../organisation/schemas/country.schema";
import { Store, StoreDocument } from "../organisation/schemas/store.schema";
import { ScopeContext } from "../../shared/types/scope-context.types";

/** v1 ApiProduct shape consumed unchanged by the storefront normaliser. */
export type CompatProduct = Record<string, unknown>;

export type CompatListQuery = {
  q?: string;
  categorySlug?: string;
  tag?: string;
  min?: number;
  max?: number;
  inStock?: boolean;
  status?: string;
  sort?: string;
  page?: number;
  limit?: number;
};

type LeanProduct = StoreProduct & { _id: Types.ObjectId };

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function oid(value: unknown): Types.ObjectId {
  return new Types.ObjectId(String(value));
}

@Injectable()
export class CatalogCompatService {
  constructor(
    @InjectModel(MasterProduct.name)
    private readonly masterModel: Model<MasterProductDocument>,
    @InjectModel(StoreProduct.name)
    private readonly storeProductModel: Model<StoreProductDocument>,
    @InjectModel(Variant.name)
    private readonly variantModel: Model<VariantDocument>,
    @InjectModel(Brand.name)
    private readonly brandModel: Model<BrandDocument>,
    @InjectModel(Category.name)
    private readonly categoryModel: Model<CategoryDocument>,
    @InjectModel(StockItemPrice.name)
    private readonly priceModel: Model<StockItemPriceDocument>,
    @InjectModel(StockLevel.name)
    private readonly stockLevelModel: Model<StockLevelDocument>,
    @InjectModel(StockMovement.name)
    private readonly stockMovementModel: Model<StockMovementDocument>,
    @InjectModel(Country.name)
    private readonly countryModel: Model<CountryDocument>,
    @InjectModel(Store.name)
    private readonly storeModel: Model<StoreDocument>,
  ) {}

  /** Resolve the online store for a company/country, or an explicit storeId. */
  async resolveStore(
    companyId: string | undefined,
    countryIso: string | undefined,
    storeId?: string,
  ): Promise<StoreDocument> {
    if (storeId && Types.ObjectId.isValid(storeId)) {
      const explicit = await this.storeModel.findById(storeId).exec();
      if (explicit) return explicit;
    }

    const companyOid =
      companyId && Types.ObjectId.isValid(companyId)
        ? new Types.ObjectId(companyId)
        : null;

    let country: CountryDocument | null = null;
    if (companyOid && countryIso) {
      country = await this.countryModel
        .findOne({ companyId: companyOid, isoCode: countryIso.toUpperCase() })
        .exec();
    }
    if (!country && companyOid) {
      country = await this.countryModel
        .findOne({ companyId: companyOid, status: "active" })
        .exec();
    }

    const filter: Record<string, unknown> = { status: "active" };
    if (country) filter["countryId"] = oid(country._id);

    const online = await this.storeModel
      .findOne({ ...filter, type: "online" })
      .exec();
    if (online) return online;

    const physical = await this.storeModel
      .findOne({ ...filter, type: "physical" })
      .exec();
    if (physical) return physical;

    const any = await this.storeModel.findOne({ status: "active" }).exec();
    if (!any) {
      throw new NotFoundException(
        "No active store found for this company/country",
      );
    }
    return any;
  }

  async listProducts(
    companyId: string | undefined,
    countryIso: string | undefined,
    query: CompatListQuery,
  ) {
    const store = await this.resolveStore(companyId, countryIso);
    const docs = await this.storeProductModel
      .find({ storeId: oid(store._id) })
      .sort({ position: 1, createdAt: -1 })
      .lean<LeanProduct[]>()
      .exec();

    const products = await this.serializeMany(docs);
    const filtered = products.filter((p) => {
      if (query.status && String(p["status"]) !== query.status) return false;
      if (
        query.categorySlug &&
        String(p["categorySlug"]) !== query.categorySlug &&
        String(p["categoryName"]).toLowerCase() !==
          query.categorySlug.toLowerCase()
      ) {
        return false;
      }
      if (query.tag && !(p["tags"] as string[]).includes(query.tag))
        return false;
      if (query.min !== undefined && Number(p["price"]) < query.min)
        return false;
      if (query.max !== undefined && Number(p["price"]) > query.max)
        return false;
      if (query.inStock && Number(p["stock"]) <= 0) return false;
      if (query.q) {
        const needle = query.q.toLowerCase();
        const haystack = [
          String(p["title"]),
          String(p["description"]),
          String(p["sku"]),
          String(p["categoryName"]),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });

    const sort = query.sort ?? "default";
    filtered.sort((a, b) => {
      if (sort === "price_asc") return Number(a["price"]) - Number(b["price"]);
      if (sort === "price_desc") return Number(b["price"]) - Number(a["price"]);
      if (sort === "name_asc" || sort === "name")
        return String(a["title"]).localeCompare(String(b["title"]));
      if (sort === "newest" || sort === "createdAt_desc")
        return String(b["createdAt"] ?? "").localeCompare(
          String(a["createdAt"] ?? ""),
        );
      return 0;
    });

    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 24));
    const total = filtered.length;
    return {
      items: filtered.slice((page - 1) * limit, page * limit),
      total,
      page,
      limit,
      pages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async getProduct(
    companyId: string | undefined,
    countryIso: string | undefined,
    slug: string,
  ) {
    const store = await this.resolveStore(companyId, countryIso);
    const doc = await this.storeProductModel
      .findOne({ storeId: oid(store._id), slug })
      .lean<LeanProduct>()
      .exec();
    if (!doc) throw new NotFoundException("Product not found");

    const [product] = await this.serializeMany([doc]);
    const others = await this.storeProductModel
      .find({ storeId: oid(store._id), _id: { $ne: oid(doc._id) } })
      .limit(4)
      .lean<LeanProduct[]>()
      .exec();
    return { product, similar: await this.serializeMany(others) };
  }

  async listCategories(type?: "category" | "section") {
    const docs = await this.categoryModel
      .find(type ? { type } : {})
      .sort({ sortOrder: 1, name: 1 })
      .lean<(Category & { _id: Types.ObjectId })[]>()
      .exec();
    if (docs.length > 0) {
      return docs.map((c) => ({
        _id: String(c._id),
        name: c.name,
        slug: c.slug,
        blurb: c.blurb ?? "",
        imageUrl: c.imageUrl ?? "",
        type: c.type,
        sortOrder: c.sortOrder ?? 0,
        subcategories: c.subcategories ?? [],
      }));
    }

    const masters = await this.masterModel
      .find()
      .lean<(MasterProduct & { _id: Types.ObjectId })[]>()
      .exec();
    const categories = new Map<string, string>();
    for (const master of masters) {
      if (master.category) {
        categories.set(slugify(master.category), master.category);
      }
    }
    return [...categories.entries()].map(([slug, name], index) => ({
      _id: slug,
      name,
      slug,
      blurb: "",
      imageUrl: "",
      type: "category" as const,
      sortOrder: index + 1,
      subcategories: [],
    }));
  }

  async getCategory(slug: string) {
    const all = await this.listCategories();
    const found = all.find((c) => c.slug === slug);
    if (!found) throw new NotFoundException("Category not found");
    return found;
  }

  async listBrands() {
    const docs = await this.brandModel
      .find()
      .sort({ name: 1 })
      .lean<(Brand & { _id: Types.ObjectId })[]>()
      .exec();
    return docs.map((b) => ({
      _id: String(b._id),
      name: b.name,
      slug: b.slug,
    }));
  }

  async createBrand(dto: { name: string; logoUrl?: string }) {
    const name = String(dto.name ?? "").trim();
    if (!name) throw new UnprocessableEntityException("Brand name is required");
    const slug = slugify(name);
    const doc = await this.brandModel
      .findOneAndUpdate(
        { slug },
        { $set: { name, slug, logoUrl: dto.logoUrl ?? null } },
        { upsert: true, new: true },
      )
      .exec();
    return { _id: String(doc?._id), name: doc?.name, slug: doc?.slug };
  }

  async updateBrand(
    id: string,
    dto: Partial<{ name: string; logoUrl: string }>,
  ) {
    const doc = await this.brandModel
      .findByIdAndUpdate(id, { $set: dto }, { new: true })
      .exec();
    if (!doc) throw new NotFoundException("Brand not found");
    return { _id: String(doc._id), name: doc.name, slug: doc.slug };
  }

  async deleteBrand(id: string) {
    await this.brandModel.deleteOne({ _id: oid(id) }).exec();
  }

  async createCategory(dto: Record<string, unknown>) {
    const name = String(dto["name"] ?? "").trim();
    if (!name)
      throw new UnprocessableEntityException("Category name is required");
    const slug = slugify(String(dto["slug"] ?? name));
    const doc = await this.categoryModel
      .findOneAndUpdate(
        { slug },
        {
          $set: {
            name,
            slug,
            blurb: String(dto["blurb"] ?? ""),
            imageUrl: String(dto["imageUrl"] ?? ""),
            type: (dto["type"] as "category" | "section") ?? "category",
            sortOrder: Number(dto["sortOrder"] ?? 0),
          },
        },
        { upsert: true, new: true },
      )
      .exec();
    return this.serializeCategory(doc);
  }

  async updateCategory(id: string, dto: Record<string, unknown>) {
    const doc = await this.categoryModel
      .findByIdAndUpdate(id, { $set: dto }, { new: true })
      .exec();
    if (!doc) throw new NotFoundException("Category not found");
    return this.serializeCategory(doc);
  }

  async deleteCategory(id: string) {
    await this.categoryModel.deleteOne({ _id: oid(id) }).exec();
  }

  async createProduct(
    companyId: string | undefined,
    countryIso: string | undefined,
    dto: Record<string, unknown>,
    ctx: ScopeContext,
  ): Promise<CompatProduct> {
    const store = await this.resolveStore(companyId, countryIso);
    const storeOid = oid(store._id);
    const countryOid = oid(store.countryId);
    const companyOid =
      companyId && Types.ObjectId.isValid(companyId)
        ? new Types.ObjectId(companyId)
        : oid(store.companyId);

    const title = String(dto["title"] ?? "").trim();
    const priceMajor = Number(dto["price"] ?? 0);
    if (!title || !Number.isFinite(priceMajor) || priceMajor <= 0) {
      throw new UnprocessableEntityException("Title and price are required");
    }

    const category = await this.resolveCategory(
      dto["categoryId"],
      dto["category"],
    );
    const master = await this.masterModel.create({
      companyId: companyOid,
      name: title,
      description: String(dto["description"] ?? ""),
      category: category?.slug ?? null,
      tags: Array.isArray(dto["tags"]) ? (dto["tags"] as string[]) : [],
      stockMode: "ready_stock",
    });

    let slug = slugify(String(dto["slug"] ?? title));
    if (await this.storeProductModel.exists({ slug })) {
      slug = `${slug}-${Date.now().toString(36)}`;
    }

    const images = Array.isArray(dto["images"])
      ? (dto["images"] as string[])
      : [];
    const storeProduct = await this.storeProductModel.create({
      masterProductId: oid(master._id),
      storeId: storeOid,
      countryId: countryOid,
      name: title,
      slug,
      description: String(dto["description"] ?? ""),
      images,
      isActive: String(dto["status"] ?? "active") !== "draft",
      position: 0,
      metadata: {
        brandId: dto["brandId"] ? String(dto["brandId"]) : null,
        categoryId: category ? String(category._id) : null,
        categoryIds: Array.isArray(dto["categoryIds"])
          ? (dto["categoryIds"] as string[])
          : [],
        specs: Array.isArray(dto["specs"]) ? dto["specs"] : [],
        packageWeightGrams: dto["packageWeightGrams"] ?? null,
        packageDims: dto["packageDims"] ?? null,
      },
    });

    await this.ensureVariants({
      storeId: storeOid,
      countryId: countryOid,
      storeProductId: oid(storeProduct._id),
      skuRoot: String(dto["sku"] ?? slug),
      sizes:
        Array.isArray(dto["sizes"]) && dto["sizes"].length
          ? (dto["sizes"] as string[])
          : ["One Size"],
      priceMinorUnits: Math.round(priceMajor * 100),
      currency: String(dto["currency"] ?? "NGN"),
      createdBy: oid(ctx.userId),
    });

    const variants = await this.variantModel
      .find({ storeProductId: oid(storeProduct._id) })
      .exec();
    await this.setStockForVariants(
      storeOid,
      countryOid,
      variants.map((v) => oid(v._id)),
      Math.max(0, Math.round(Number(dto["stock"] ?? 0))),
      ctx,
    );

    const doc = await this.storeProductModel
      .findById(storeProduct._id)
      .lean<LeanProduct>()
      .exec();
    const [serialized] = await this.serializeMany([doc!]);
    return serialized;
  }

  async updateProduct(
    id: string,
    dto: Record<string, unknown>,
    ctx: ScopeContext,
  ): Promise<CompatProduct> {
    const existing = await this.storeProductModel.findById(id).exec();
    if (!existing) throw new NotFoundException("Product not found");
    const master = await this.masterModel
      .findById(existing.masterProductId)
      .exec();

    const updates: Record<string, unknown> = {};
    if (dto["title"] !== undefined) updates["name"] = String(dto["title"]);
    if (dto["description"] !== undefined)
      updates["description"] = String(dto["description"]);
    if (dto["images"] !== undefined && Array.isArray(dto["images"]))
      updates["images"] = dto["images"];
    if (dto["status"] !== undefined)
      updates["isActive"] = String(dto["status"]) !== "draft";

    const metadata = {
      ...((existing.metadata as Record<string, unknown>) ?? {}),
    };
    if (dto["specs"] !== undefined) metadata["specs"] = dto["specs"];
    if (dto["packageWeightGrams"] !== undefined)
      metadata["packageWeightGrams"] = dto["packageWeightGrams"];
    if (dto["packageDims"] !== undefined)
      metadata["packageDims"] = dto["packageDims"];
    updates["metadata"] = metadata;

    await this.storeProductModel
      .findByIdAndUpdate(id, { $set: updates })
      .exec();

    if (master) {
      const masterUpdates: Record<string, unknown> = {};
      if (dto["title"] !== undefined)
        masterUpdates["name"] = String(dto["title"]);
      if (dto["description"] !== undefined)
        masterUpdates["description"] = String(dto["description"]);
      if (dto["tags"] !== undefined && Array.isArray(dto["tags"]))
        masterUpdates["tags"] = dto["tags"];
      if (dto["category"] !== undefined)
        masterUpdates["category"] = String(dto["category"]);
      if (Object.keys(masterUpdates).length > 0) {
        await this.masterModel
          .findByIdAndUpdate(master._id, { $set: masterUpdates })
          .exec();
      }
    }

    const variants = await this.variantModel
      .find({ storeProductId: oid(id) })
      .exec();

    if (dto["price"] !== undefined && variants.length > 0) {
      const priceMinor = Math.round(Number(dto["price"]) * 100);
      const now = new Date();
      await this.priceModel.updateMany(
        {
          variantId: { $in: variants.map((v) => oid(v._id)) },
          effectiveTo: null,
        },
        { $set: { effectiveTo: now } },
      );
      for (const variant of variants) {
        await this.priceModel.create({
          storeId: oid(existing.storeId),
          countryId: oid(existing.countryId),
          variantId: oid(variant._id),
          price: priceMinor,
          currency: String(dto["currency"] ?? "NGN"),
          effectiveFrom: now,
          effectiveTo: null,
          createdBy: oid(ctx.userId),
          createdAt: now,
        });
      }
    }

    if (dto["stock"] !== undefined && variants.length > 0) {
      await this.setStockForVariants(
        oid(existing.storeId),
        oid(existing.countryId),
        variants.map((v) => oid(v._id)),
        Math.max(0, Math.round(Number(dto["stock"]))),
        ctx,
      );
    }

    if (Array.isArray(dto["sizes"]) && dto["sizes"].length > 0) {
      const price = await this.currentPrice(variants[0]?._id);
      await this.ensureVariants({
        storeId: oid(existing.storeId),
        countryId: oid(existing.countryId),
        storeProductId: oid(existing._id),
        skuRoot: String(variants[0]?.sku ?? existing.slug ?? "SKU"),
        sizes: dto["sizes"] as string[],
        priceMinorUnits: price ?? 0,
        currency: String(dto["currency"] ?? "NGN"),
        createdBy: oid(ctx.userId),
      });
    }

    const doc = await this.storeProductModel
      .findById(id)
      .lean<LeanProduct>()
      .exec();
    const [serialized] = await this.serializeMany([doc!]);
    return serialized;
  }

  async archiveProduct(id: string): Promise<CompatProduct> {
    const doc = await this.storeProductModel
      .findByIdAndUpdate(id, { $set: { isActive: false } }, { new: true })
      .lean<LeanProduct>()
      .exec();
    if (!doc) throw new NotFoundException("Product not found");
    const [serialized] = await this.serializeMany([doc]);
    serialized["status"] = "draft";
    return serialized;
  }

  async toggleTag(id: string, tag: string): Promise<CompatProduct> {
    const existing = await this.storeProductModel.findById(id).exec();
    if (!existing) throw new NotFoundException("Product not found");
    const master = await this.masterModel
      .findById(existing.masterProductId)
      .exec();
    if (!master) throw new NotFoundException("Master product not found");
    const tags = new Set(master.tags ?? []);
    if (tags.has(tag)) tags.delete(tag);
    else tags.add(tag);
    master.tags = [...tags];
    await master.save();

    const doc = await this.storeProductModel
      .findById(id)
      .lean<LeanProduct>()
      .exec();
    const [serialized] = await this.serializeMany([doc!]);
    return serialized;
  }

  async setStock(
    productId: string,
    stock: number,
    ctx: ScopeContext,
  ): Promise<void> {
    const product = await this.storeProductModel.findById(productId).exec();
    if (!product) throw new NotFoundException("Product not found");
    const variants = await this.variantModel
      .find({ storeProductId: oid(product._id) })
      .exec();
    if (variants.length === 0) return;
    await this.setStockForVariants(
      oid(product.storeId),
      oid(product.countryId),
      variants.map((v) => oid(v._id)),
      Math.max(0, Math.round(stock)),
      ctx,
    );
  }

  // ─── Private helpers ─────────────────────────────────────────────────────

  private serializeCategory(doc: CategoryDocument | null) {
    if (!doc) throw new NotFoundException("Category not found");
    return {
      _id: String(doc._id),
      name: doc.name,
      slug: doc.slug,
      blurb: doc.blurb ?? "",
      imageUrl: doc.imageUrl ?? "",
      type: doc.type,
      sortOrder: doc.sortOrder ?? 0,
      subcategories: doc.subcategories ?? [],
    };
  }

  private async resolveCategory(
    categoryId: unknown,
    categoryName: unknown,
  ): Promise<CategoryDocument | null> {
    if (categoryId && Types.ObjectId.isValid(String(categoryId))) {
      const doc = await this.categoryModel.findById(String(categoryId)).exec();
      if (doc) return doc;
    }
    const name = String(categoryName ?? "").trim();
    if (!name) return null;
    const slug = slugify(name);
    return this.categoryModel
      .findOneAndUpdate(
        { slug },
        { $setOnInsert: { name, slug, type: "category", sortOrder: 999 } },
        { upsert: true, new: true },
      )
      .exec();
  }

  private async ensureVariants(input: {
    storeId: Types.ObjectId;
    countryId: Types.ObjectId;
    storeProductId: Types.ObjectId;
    skuRoot: string;
    sizes: string[];
    priceMinorUnits: number;
    currency: string;
    createdBy: Types.ObjectId;
  }) {
    const existing = await this.variantModel
      .find({ storeProductId: input.storeProductId })
      .exec();
    const existingSizes = new Set(
      existing.map((v) => {
        const attrs = v.attributes as unknown as
          Map<string, string> | Record<string, string>;
        return attrs instanceof Map
          ? String(attrs.get("size") ?? "")
          : String((attrs as Record<string, string>)["size"] ?? "");
      }),
    );

    for (const size of input.sizes) {
      if (existingSizes.has(size)) continue;
      const sku = `${input.skuRoot}-${slugify(size)}`.toUpperCase();
      try {
        const variant = await this.variantModel.create({
          storeProductId: input.storeProductId,
          storeId: input.storeId,
          sku,
          attributes: { size, color: "Default" },
          isActive: true,
        });
        await this.priceModel.create({
          storeId: input.storeId,
          countryId: input.countryId,
          variantId: oid(variant._id),
          price: input.priceMinorUnits,
          currency: input.currency,
          effectiveFrom: null,
          effectiveTo: null,
          createdBy: input.createdBy,
          createdAt: new Date(),
        });
        await this.stockLevelModel.create({
          storeId: input.storeId,
          countryId: input.countryId,
          variantId: oid(variant._id),
          onHand: 0,
          reserved: 0,
          inTransit: 0,
          averageCost: 0,
          lowStockThreshold: 3,
        });
      } catch {
        // Duplicate SKU for this size — skip instead of failing the whole save.
      }
    }
  }

  private async setStockForVariants(
    storeId: Types.ObjectId,
    countryId: Types.ObjectId,
    variantIds: Types.ObjectId[],
    targetTotal: number,
    ctx: ScopeContext,
  ) {
    const levels = await this.stockLevelModel
      .find({ storeId, variantId: { $in: variantIds } })
      .exec();
    const currentTotal = levels.reduce(
      (sum, level) => sum + (level.onHand ?? 0),
      0,
    );
    const delta = targetTotal - currentTotal;
    if (delta === 0) return;

    const primary = levels[0];
    const variantId = primary ? oid(primary.variantId) : variantIds[0];
    if (!variantId) return;

    if (delta > 0) {
      await this.stockLevelModel.updateOne(
        { storeId, variantId },
        { $inc: { onHand: delta }, $set: { countryId } },
        { upsert: true },
      );
    } else {
      await this.stockLevelModel.updateOne(
        { storeId, variantId },
        { $inc: { onHand: Math.max(delta, -(primary?.onHand ?? 0)) } },
      );
    }

    await this.stockMovementModel.create({
      storeId,
      countryId,
      variantId,
      type: "count_adjustment",
      qty: Math.max(1, Math.abs(delta)),
      unitCost: null,
      reference: "admin:set-stock",
      referenceId: String(variantId),
      notes: `Set product stock to ${targetTotal} (delta ${delta}) by ${ctx.userId}`,
      createdAt: new Date(),
    });
  }

  private async currentPrice(variantId: unknown): Promise<number | null> {
    if (!variantId) return null;
    const price = await this.priceModel
      .findOne({ variantId: oid(variantId), effectiveTo: null })
      .sort({ createdAt: -1 })
      .lean<StockItemPriceDocument & { _id: Types.ObjectId }>()
      .exec();
    return price?.price ?? null;
  }

  private async serializeMany(docs: LeanProduct[]): Promise<CompatProduct[]> {
    if (docs.length === 0) return [];

    const productIds = docs.map((d) => oid(d._id));
    const masterIds = docs.map((d) => oid(d.masterProductId));

    const variants = await this.variantModel
      .find({ storeProductId: { $in: productIds } })
      .lean<(Variant & { _id: Types.ObjectId })[]>()
      .exec();
    const variantIds = variants.map((v) => oid(v._id));

    const [prices, levels, masters] = await Promise.all([
      this.priceModel
        .find({ effectiveTo: null, variantId: { $in: variantIds } })
        .lean<(StockItemPrice & { _id: Types.ObjectId })[]>()
        .exec(),
      this.stockLevelModel
        .find({ variantId: { $in: variantIds } })
        .lean<(StockLevel & { _id: Types.ObjectId })[]>()
        .exec(),
      this.masterModel
        .find({ _id: { $in: masterIds } })
        .lean<(MasterProduct & { _id: Types.ObjectId })[]>()
        .exec(),
    ]);

    const variantsByProduct = new Map<
      string,
      (Variant & { _id: Types.ObjectId })[]
    >();
    for (const variant of variants) {
      const key = String(variant.storeProductId);
      const list = variantsByProduct.get(key) ?? [];
      list.push(variant);
      variantsByProduct.set(key, list);
    }
    const masterById = new Map(masters.map((m) => [String(m._id), m]));
    const priceByVariant = new Map<string, number>();
    const currencyByVariant = new Map<string, string>();
    for (const price of prices) {
      const key = String(price.variantId);
      const existing = priceByVariant.get(key);
      if (existing === undefined || price.price < existing) {
        priceByVariant.set(key, price.price);
        currencyByVariant.set(key, price.currency);
      }
    }
    const levelByVariant = new Map(levels.map((l) => [String(l.variantId), l]));

    return docs.map((doc) => {
      const productId = String(doc._id);
      const productVariants = variantsByProduct.get(productId) ?? [];
      const master = masterById.get(String(doc.masterProductId));
      const metadata = (doc.metadata as Record<string, unknown>) ?? {};

      let priceMinor: number | null = null;
      let currency = "NGN";
      let stock = 0;
      let reserved = 0;
      const sizes = new Set<string>();
      let sku = productId.slice(-8).toUpperCase();

      for (const variant of productVariants) {
        const variantId = String(variant._id);
        const variantPrice = priceByVariant.get(variantId);
        if (variantPrice !== undefined) {
          if (priceMinor === null || variantPrice < priceMinor) {
            priceMinor = variantPrice;
            currency = currencyByVariant.get(variantId) ?? currency;
          }
        }
        const level = levelByVariant.get(variantId);
        stock += level?.onHand ?? 0;
        reserved += level?.reserved ?? 0;

        const attrs = variant.attributes as unknown as
          Map<string, string> | Record<string, string>;
        const size =
          attrs instanceof Map
            ? attrs.get("size")
            : (attrs as Record<string, string>)["size"];
        if (size) sizes.add(size);
        if (productVariants.indexOf(variant) === 0) sku = variant.sku;
      }

      const categoryName = master?.category ?? "";
      const categorySlug = categoryName ? slugify(categoryName) : "";
      const tags = master?.tags ?? [];

      return {
        _id: productId,
        sku,
        slug: doc.slug ?? "",
        title: doc.name,
        brandName: "Labi",
        brandSlug: "labi",
        brandId: String(metadata["brandId"] ?? ""),
        categoryName,
        categorySlug,
        categoryId: String(metadata["categoryId"] ?? ""),
        categories: [
          {
            id: String(metadata["categoryId"] ?? categorySlug),
            name: categoryName,
            slug: categorySlug,
          },
        ],
        price: priceMinor === null ? 0 : priceMinor / 100,
        compareAtPrice: null,
        stock,
        reserved,
        images: doc.images ?? [],
        description: doc.description ?? "",
        descriptionHtml: "",
        specs: Array.isArray(metadata["specs"]) ? metadata["specs"] : [],
        status: doc.isActive ? "active" : "draft",
        tags,
        sizes: [...sizes],
        colors: [],
        ratingAvg: 0,
        ratingCount: 0,
        stockStatus:
          stock <= 0 ? "out_of_stock" : stock <= 5 ? "low_stock" : "in_stock",
        createdAt: (doc as unknown as Record<string, unknown>)["createdAt"],
        updatedAt: (doc as unknown as Record<string, unknown>)["updatedAt"],
      };
    });
  }
}
