import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ConflictException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { ConfigService } from "@nestjs/config";
import {
  MasterProduct,
  MasterProductDocument,
} from "./schemas/master-product.schema";
import {
  StoreProduct,
  StoreProductDocument,
} from "./schemas/store-product.schema";
import { Variant, VariantDocument } from "./schemas/variant.schema";
import {
  StockItemPrice,
  StockItemPriceDocument,
} from "../pricing/schemas/stock-item-price.schema";
import {
  StockLevel,
  StockLevelDocument,
} from "../inventory/schemas/stock-level.schema";
import { ScopedMongooseRepository } from "../../core/scope/scoped-mongoose.repository";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CatalogueCacheService } from "./cache/catalogue-cache.service";
import { SizeChartService } from "./size-chart.service";
import { CreateMasterProductDto } from "./dto/create-master-product.dto";
import { UpdateMasterProductDto } from "./dto/update-master-product.dto";
import { CreateStoreProductDto } from "./dto/create-store-product.dto";
import { UpdateStoreProductDto } from "./dto/update-store-product.dto";
import { CreateVariantDto } from "./dto/create-variant.dto";
import { UpdateVariantDto } from "./dto/update-variant.dto";
import { ListProductsQueryDto } from "./dto/list-products-query.dto";
import { ListMasterProductsQueryDto } from "./dto/list-master-products-query.dto";

/** Enriched variant shape returned to the storefront. */
export interface VariantWithPriceAndStock {
  _id: string;
  storeProductId: string;
  storeId: string;
  sku: string;
  attributes: Record<string, string>;
  isActive: boolean;
  /** Resolved price in minor currency units. null when no price record exists. */
  priceMinorUnits: number | null;
  /** ISO 4217 currency code. null when no price record exists. */
  currency: string | null;
  /** onHand − reserved; null when no StockLevel row exists (treat as 0). */
  availableStock: number | null;
  inStock: boolean;
  /**
   * Availability status for the storefront UI:
   *   "in_stock"   — available > 0
   *   "preorder"   — available <= 0 and preorderEnabled = true
   *   "out_of_stock" — available <= 0 and preorderEnabled = false
   */
  availabilityStatus: "in_stock" | "preorder" | "out_of_stock";
  preorderEnabled: boolean;
  /** Lead days shown on preorder confirmation; null when preorderEnabled is false. */
  preorderLeadDays: number | null;
  /** Variant weight in grams; null when not set. */
  weightGrams: number | null;
}

/** Enriched product listing item — includes cheapest price and total stock. */
export interface ProductListItem {
  _id: string;
  storeId: string;
  countryId: string;
  masterProductId: string;
  name: string;
  slug: string | null;
  description?: string;
  images: string[];
  imageUrls: string[];
  isActive: boolean;
  position: number;
  metadata?: Record<string, unknown>;
  /** Cheapest active variant price in minor currency units; null = no price set. */
  fromPriceMinorUnits: number | null;
  currency: string | null;
  /** Total available stock across all active variants. */
  totalAvailableStock: number;
  inStock: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

/** Lean master product row for the admin master-product picker. */
export interface MasterProductListItem {
  id: string;
  companyId: string;
  name: string;
  description?: string | null;
  category?: string | null;
  categories: string[];
  gender: string | null;
  stockMode?: string | null;
  tags: string[];
  /** Number of StoreProducts derived from this master product. */
  storeProductCount: number;
  /** Distinct stores carrying this master product. */
  storeIds: string[];
  createdAt?: Date;
  updatedAt?: Date;
}

export interface MasterProductListResult {
  items: MasterProductListItem[];
  total: number;
  limit: number;
  skip: number;
}

@Injectable()
export class CatalogueService {
  private readonly storeProductRepo: ScopedMongooseRepository<StoreProductDocument>;
  private readonly variantRepo: ScopedMongooseRepository<VariantDocument>;

  constructor(
    @InjectModel(MasterProduct.name)
    private readonly masterProductModel: Model<MasterProductDocument>,
    @InjectModel(StoreProduct.name)
    private readonly storeProductModel: Model<StoreProductDocument>,
    @InjectModel(Variant.name)
    private readonly variantModel: Model<VariantDocument>,
    @InjectModel(StockItemPrice.name)
    private readonly stockItemPriceModel: Model<StockItemPriceDocument>,
    @InjectModel(StockLevel.name)
    private readonly stockLevelModel: Model<StockLevelDocument>,
    private readonly config: ConfigService,
    private readonly catalogueCache: CatalogueCacheService,
    private readonly sizeChartService: SizeChartService,
  ) {
    this.storeProductRepo = new ScopedMongooseRepository(
      this.storeProductModel,
    );
    this.variantRepo = new ScopedMongooseRepository(this.variantModel);
  }

  // ─── Cloudinary URL helper ──────────────────────────────────────────────────

  private buildCdnUrl(publicId: string): string {
    // If the stored value is already a full URL (uploaded via Cloudinary SDK
    // which returns absolute URLs), return it unchanged to avoid double-prefixing.
    if (publicId.startsWith("http://") || publicId.startsWith("https://")) {
      return publicId;
    }
    const cloudName = this.config.get<string>("cloudinaryCloudName") ?? "";
    return `https://res.cloudinary.com/${cloudName}/image/upload/${publicId}`;
  }

  private attachCdnUrls(
    doc: StoreProductDocument,
  ): StoreProductDocument & { imageUrls: string[] } {
    const plain = (doc.toObject ? doc.toObject() : { ...doc }) as Record<
      string,
      unknown
    >;
    return {
      ...plain,
      imageUrls: ((plain["images"] as string[]) ?? []).map((id: string) =>
        this.buildCdnUrl(id),
      ),
    } as unknown as StoreProductDocument & { imageUrls: string[] };
  }

  // ─── MasterProduct ──────────────────────────────────────────────────────────

  async createMasterProduct(
    dto: CreateMasterProductDto,
    _ctx: ScopeContext,
  ): Promise<MasterProductDocument> {
    if (dto.category && !dto.categories?.length) {
      (dto as unknown as Record<string, unknown>).categories = [dto.category];
    }
    const doc = await this.masterProductModel.create({
      ...dto,
      companyId: new Types.ObjectId(dto.companyId),
    });
    return doc;
  }

  async getMasterProduct(
    id: string,
    _ctx: ScopeContext,
  ): Promise<MasterProductDocument> {
    const doc = await this.masterProductModel.findById(id).exec();
    if (!doc) throw new NotFoundException("MasterProduct not found");
    return doc;
  }

  async updateMasterProduct(
    id: string,
    dto: UpdateMasterProductDto,
    _ctx: ScopeContext,
  ): Promise<MasterProductDocument> {
    // Partial-PATCH semantics: only fields the DTO carries reach Mongo, but
    // carried clears (empty description, null gender, empty categories/tags)
    // are applied explicitly so clearing works end-to-end instead of being
    // dropped and silently keeping the previous value.
    const body = dto as unknown as Record<string, unknown>;
    const set: Record<string, unknown> = {};
    if (body["companyId"] !== undefined) set["companyId"] = body["companyId"];
    if (body["name"] !== undefined) set["name"] = body["name"];
    if (body["description"] !== undefined) {
      set["description"] = String(body["description"]).length
        ? body["description"]
        : null;
    }
    const categories = body["categories"] as string[] | undefined;
    if (categories !== undefined && categories.length > 0) {
      set["categories"] = categories;
    } else if (body["category"] !== undefined) {
      // Legacy single-category payload seeds categories[].
      set["categories"] = [body["category"] as string];
    } else if (categories !== undefined) {
      set["categories"] = categories; // explicit empty array clears
    }
    if (body["gender"] !== undefined) set["gender"] = body["gender"];
    if (body["tags"] !== undefined) set["tags"] = body["tags"];
    if (body["stockMode"] !== undefined) set["stockMode"] = body["stockMode"];
    const doc = await this.masterProductModel
      .findByIdAndUpdate(id, { $set: set }, { new: true })
      .exec();
    if (!doc) throw new NotFoundException("MasterProduct not found");
    return doc;
  }

  /**
   * List master products for the admin master-product picker.
   *
   * Scope resolution mirrors suppliers findAll:
   *   - super_admin and the "global" companyId sentinel list unscoped;
   *   - otherwise results are filtered to the caller's valid companyId
   *     ObjectId, and an unresolvable scope sees no rows ($in: []).
   *
   * Store usage (storeProductCount + storeIds) is derived from a single
   * aggregation over the storeproducts collection grouped by masterProductId,
   * never from per-master queries.
   */
  async listMasterProducts(
    query: ListMasterProductsQueryDto,
    ctx: ScopeContext,
  ): Promise<MasterProductListResult> {
    const isSuperAdmin = ctx.roles.includes("super_admin");
    const filter: Record<string, unknown> = {};

    if (!isSuperAdmin && ctx.companyId !== "global") {
      if (ctx.companyId && Types.ObjectId.isValid(ctx.companyId)) {
        filter["companyId"] = new Types.ObjectId(ctx.companyId);
      } else {
        filter["companyId"] = { $in: [] };
      }
    }

    // Clauses are combined with $and so text search, category, and gender
    // filters never collapse into a single $or (which would OR them).
    const andClauses: Record<string, unknown>[] = [];

    // Case-insensitive substring search on name/description. The pattern is
    // escaped so client input is treated literally, never as regex syntax.
    if (query.q && query.q.trim().length > 0) {
      const escaped = query.q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const matcher = { $regex: escaped, $options: "i" };
      andClauses.push({ $or: [{ name: matcher }, { description: matcher }] });
    }

    // Category filter: same $or over the categories array and the legacy
    // category string that listProducts applies on MasterProduct.
    if (query.category) {
      andClauses.push({
        $or: [
          { categories: { $in: [query.category] } },
          { category: query.category },
        ],
      });
    }

    if (andClauses.length > 0) {
      filter["$and"] = andClauses;
    }

    // Gender filter: men/women also match unisex masters (same fan-out as
    // listProducts).
    if (query.gender) {
      filter["gender"] =
        query.gender === "men" || query.gender === "women"
          ? { $in: [query.gender, "unisex"] }
          : query.gender;
    }

    // Admin-only listing: the master picker widens one fetch window instead of
    // paging client-side, so its cap (1000) is higher than the storefront's 100.
    const limit = Math.min(Math.max(1, query.limit ?? 20), 1000);
    const skip = Math.max(0, query.skip ?? 0);

    const [docs, total] = await Promise.all([
      this.masterProductModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      this.masterProductModel.countDocuments(filter).exec(),
    ]);

    const masterIds = docs.map((doc) => doc._id as Types.ObjectId);

    const usageRows = masterIds.length
      ? ((await this.storeProductModel
          .aggregate([
            { $match: { masterProductId: { $in: masterIds } } },
            {
              $group: {
                _id: "$masterProductId",
                storeProductCount: { $sum: 1 },
                storeIds: { $addToSet: "$storeId" },
              },
            },
          ])
          .exec()) as Array<{
          _id: unknown;
          storeProductCount: number;
          storeIds: unknown[];
        }>)
      : [];

    const usageByMasterId = new Map(
      usageRows.map((row) => [
        String(row._id),
        {
          storeProductCount: row.storeProductCount ?? 0,
          storeIds: (row.storeIds ?? []).map((id) => String(id)),
        },
      ]),
    );

    const items: MasterProductListItem[] = docs.map((doc) => {
      const plain = (doc.toObject ? doc.toObject() : { ...doc }) as Record<
        string,
        unknown
      >;
      const usage = usageByMasterId.get(String(doc._id));
      return {
        id: String(doc._id),
        companyId: String(doc.companyId),
        name: doc.name,
        description: doc.description ?? null,
        category: doc.category ?? null,
        categories: doc.categories ?? [],
        gender: doc.gender ?? null,
        stockMode: doc.stockMode ?? null,
        tags: doc.tags ?? [],
        storeProductCount: usage?.storeProductCount ?? 0,
        storeIds: usage?.storeIds ?? [],
        createdAt: plain["createdAt"] as Date | undefined,
        updatedAt: plain["updatedAt"] as Date | undefined,
      };
    });

    return { items, total, limit, skip };
  }

  // ─── StoreProduct ───────────────────────────────────────────────────────────

  private buildSlug(text: string): string {
    return text
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, "")
      .trim()
      .replace(/[\s-]+/g, "-");
  }

  async createStoreProduct(
    dto: CreateStoreProductDto,
    _ctx: ScopeContext,
  ): Promise<StoreProductDocument> {
    const doc = await this.storeProductModel.create({
      ...dto,
      masterProductId: new Types.ObjectId(dto.masterProductId),
      storeId: new Types.ObjectId(dto.storeId),
      countryId: new Types.ObjectId(dto.countryId),
    });
    const suffix = doc._id.toString().slice(-4);
    const slugBase = this.buildSlug(dto.slug ?? dto.name);
    const slug = `${slugBase}-${suffix}`;
    doc.slug = slug;
    await doc.save();
    return doc;
  }

  async getStoreProduct(
    id: string,
    ctx: ScopeContext,
  ): Promise<StoreProductDocument & { imageUrls: string[] }> {
    const doc = await this.storeProductRepo.findOneScoped(
      { _id: new Types.ObjectId(id) },
      ctx,
    );
    if (!doc) throw new NotFoundException("StoreProduct not found");
    return this.attachCdnUrls(doc);
  }

  async updateStoreProduct(
    id: string,
    dto: UpdateStoreProductDto,
    ctx: ScopeContext,
  ): Promise<StoreProductDocument & { imageUrls: string[] }> {
    const existing = await this.storeProductRepo.findOneScoped(
      { _id: new Types.ObjectId(id) },
      ctx,
    );
    if (!existing) throw new NotFoundException("StoreProduct not found");

    const doc = await this.storeProductModel
      .findByIdAndUpdate(id, { $set: dto }, { new: true })
      .exec();
    if (!doc) throw new NotFoundException("StoreProduct not found");

    // Phase 4: cache invalidation after update (Requirement 51.3)
    const slug = doc.slug ?? existing.slug ?? null;
    if (slug) {
      await this.catalogueCache.invalidate(String(doc.storeId), String(slug));
    }
    return this.attachCdnUrls(doc);
  }

  /**
   * Public product lookup by store + product ID.
   * Returns the same enriched shape as listProducts items.
   */
  async getStoreProductById(
    storeId: string,
    productId: string,
  ): Promise<ProductListItem> {
    const doc = await this.storeProductModel
      .findOne({
        _id: new Types.ObjectId(productId),
        storeId: new Types.ObjectId(storeId),
      })
      .exec();
    if (!doc) throw new NotFoundException("StoreProduct not found");
    return this.enrichProduct(doc);
  }

  /**
   * Phase 4: cache-aside product read by store + slug.
   * Requirements: 51.1, 51.2
   */
  async getProductBySlug(
    storeId: string,
    slug: string,
  ): Promise<{ data: Record<string, unknown>; cache: "HIT" | "MISS" }> {
    const cached = await this.catalogueCache.get(storeId, slug);
    if (cached && typeof cached === "object") {
      return { data: cached as Record<string, unknown>, cache: "HIT" };
    }
    const doc = await this.storeProductModel
      .findOne({
        storeId: new Types.ObjectId(storeId),
        slug,
      })
      .exec();
    if (!doc) throw new NotFoundException("StoreProduct not found");
    const plain = (doc.toObject ? doc.toObject() : { ...doc }) as Record<
      string,
      unknown
    >;
    await this.catalogueCache.set(storeId, slug, plain);
    return { data: plain, cache: "MISS" };
  }

  /**
   * Intersect an existing masterProductId filter (either undefined or a
   * { $in: [...] } clause) with a fresh set of matching master ids, so the
   * masterProductId param and the category/gender filters all apply.
   */
  private intersectMasterIdFilter(
    existing: unknown,
    masterIds: unknown[],
  ): { $in: unknown[] } {
    const existingIds = (existing as { $in?: unknown[] } | undefined)?.$in;
    if (!existingIds) {
      return { $in: masterIds };
    }
    const masterIdSet = new Set(masterIds.map((mid) => String(mid)));
    return {
      $in: existingIds.filter((id) => masterIdSet.has(String(id))),
    };
  }

  /**
   * Public product listing for a store with optional text search and filters.
   * Supports: q (text search), isActive, category (via MasterProduct), limit, skip.
   */
  async listProducts(
    storeId: string,
    query: ListProductsQueryDto,
  ): Promise<ProductListItem[]> {
    const filter: Record<string, unknown> = {
      storeId: new Types.ObjectId(storeId),
      isActive: query.isActive !== false,
    };

    // Text search using the $text index on name + description
    if (query.q && query.q.trim().length > 0) {
      filter["$text"] = { $search: query.q };
    }

    // Master product filter: route/query param ids are client-supplied, so
    // reject non-hex values with a 400 instead of a cast throw (HTTP 500).
    // Seeded as $in so the category/gender branches below can intersect it.
    if (query.masterProductId) {
      if (!Types.ObjectId.isValid(query.masterProductId)) {
        throw new BadRequestException(
          "masterProductId must be a valid MongoDB ObjectId",
        );
      }
      filter["masterProductId"] = {
        $in: [new Types.ObjectId(query.masterProductId)],
      };
    }

    // Category filter: requires a lookup on MasterProduct
    // We do a two-step query to keep it simple and avoid an aggregation pipeline
    if (query.category) {
      const matchingMasters = await this.masterProductModel
        .find(
          {
            $or: [
              { categories: { $in: [query.category] } },
              { category: query.category },
            ],
          },
          { _id: 1 },
        )
        .exec();
      const masterIds = matchingMasters.map((m) => m._id);
      filter["masterProductId"] = this.intersectMasterIdFilter(
        filter["masterProductId"],
        masterIds,
      );
    }

    // Gender filter: men/women also match unisex products
    if (query.gender) {
      const genderFilter =
        query.gender === "men" || query.gender === "women"
          ? { $in: [query.gender, "unisex"] }
          : query.gender;
      const matchingMasters = await this.masterProductModel
        .find({ gender: genderFilter }, { _id: 1 })
        .exec();
      const masterIds = matchingMasters.map((m) => m._id);
      filter["masterProductId"] = this.intersectMasterIdFilter(
        filter["masterProductId"],
        masterIds,
      );
    }

    const limit = Math.min(Math.max(1, query.limit ?? 20), 100);
    const skip = Math.max(0, query.skip ?? 0);

    const docs = await this.storeProductModel
      .find(filter)
      .skip(skip)
      .limit(limit)
      .sort(
        query.q
          ? { score: { $meta: "textScore" } }
          : { position: 1, createdAt: -1 },
      )
      .exec();

    return Promise.all(docs.map((doc) => this.enrichProduct(doc)));
  }

  /**
   * Get all active variants for a store product, enriched with their
   * resolved price and available stock.
   */
  async getProductVariants(
    storeId: string,
    productId: string,
  ): Promise<VariantWithPriceAndStock[]> {
    const variants = await this.variantModel
      .find({
        storeProductId: new Types.ObjectId(productId),
        storeId: new Types.ObjectId(storeId),
        isActive: true,
      })
      .exec();

    return Promise.all(variants.map((v) => this.enrichVariant(v, storeId)));
  }

  // ─── Price + stock helpers ──────────────────────────────────────────────────

  private async resolvePrice(
    storeId: string,
    variantId: Types.ObjectId,
  ): Promise<{ price: number; currency: string } | null> {
    const now = new Date();
    const dateRanged = await this.stockItemPriceModel
      .findOne({
        storeId: new Types.ObjectId(storeId),
        variantId,
        effectiveFrom: { $lte: now },
        effectiveTo: { $gte: now },
      })
      .sort({ effectiveFrom: -1 })
      .exec();
    if (dateRanged)
      return { price: dateRanged.price, currency: dateRanged.currency };

    const openEnded = await this.stockItemPriceModel
      .findOne({
        storeId: new Types.ObjectId(storeId),
        variantId,
        effectiveTo: null,
      })
      .sort({ createdAt: -1 })
      .exec();
    if (openEnded)
      return { price: openEnded.price, currency: openEnded.currency };

    return null;
  }

  private async resolveStock(
    storeId: string,
    variantId: Types.ObjectId,
  ): Promise<{
    available: number | null;
    preorderEnabled: boolean;
    preorderLeadDays: number | null;
  }> {
    const level = await this.stockLevelModel
      .findOne({ storeId: new Types.ObjectId(storeId), variantId })
      .exec();
    if (!level)
      return {
        available: null,
        preorderEnabled: false,
        preorderLeadDays: null,
      };
    return {
      available: Math.max(0, (level.onHand ?? 0) - (level.reserved ?? 0)),
      preorderEnabled: level.preorderEnabled ?? false,
      preorderLeadDays: level.preorderLeadDays ?? null,
    };
  }

  private async enrichVariant(
    variant: VariantDocument,
    storeId: string,
  ): Promise<VariantWithPriceAndStock> {
    const variantId = variant._id as Types.ObjectId;
    const [priceData, stockData] = await Promise.all([
      this.resolvePrice(storeId, variantId),
      this.resolveStock(storeId, variantId),
    ]);

    const attrs: Record<string, string> = {};
    if (variant.attributes instanceof Map) {
      for (const [k, v] of variant.attributes.entries()) attrs[k] = v;
    } else if (variant.attributes) {
      Object.assign(attrs, variant.attributes as Record<string, string>);
    }

    const available = stockData.available;
    const preorderEnabled = stockData.preorderEnabled;
    let availabilityStatus: "in_stock" | "preorder" | "out_of_stock";
    if ((available ?? 0) > 0) {
      availabilityStatus = "in_stock";
    } else if (preorderEnabled) {
      availabilityStatus = "preorder";
    } else {
      availabilityStatus = "out_of_stock";
    }

    return {
      _id: String(variantId),
      storeProductId: String(variant.storeProductId),
      storeId: String(variant.storeId),
      sku: variant.sku,
      attributes: attrs,
      isActive: variant.isActive,
      priceMinorUnits: priceData?.price ?? null,
      currency: priceData?.currency ?? null,
      availableStock: available,
      inStock: (available ?? 0) > 0,
      availabilityStatus,
      preorderEnabled,
      preorderLeadDays: stockData.preorderLeadDays,
      weightGrams: variant.weightGrams ?? null,
    };
  }

  private async enrichProduct(
    doc: StoreProductDocument,
  ): Promise<ProductListItem> {
    const storeId = String(doc.storeId);
    const productId = doc._id as Types.ObjectId;

    const variants = await this.variantModel
      .find({
        storeProductId: productId,
        storeId: new Types.ObjectId(storeId),
        isActive: true,
      })
      .exec();

    let fromPriceMinorUnits: number | null = null;
    let currency: string | null = null;
    let totalAvailableStock = 0;

    await Promise.all(
      variants.map(async (v) => {
        const variantId = v._id as Types.ObjectId;
        const [priceData, stockData] = await Promise.all([
          this.resolvePrice(storeId, variantId),
          this.resolveStock(storeId, variantId),
        ]);
        const available = stockData.available;
        if (
          priceData &&
          (fromPriceMinorUnits === null ||
            priceData.price < fromPriceMinorUnits)
        ) {
          fromPriceMinorUnits = priceData.price;
          currency = priceData.currency;
        }
        totalAvailableStock += available ?? 0;
      }),
    );

    const plain = (doc.toObject ? doc.toObject() : { ...doc }) as Record<
      string,
      unknown
    >;

    return {
      _id: String(productId),
      storeId: String(doc.storeId),
      countryId: String(doc.countryId),
      masterProductId: String(doc.masterProductId),
      name: doc.name,
      slug: doc.slug,
      description: doc.description,
      images: doc.images,
      imageUrls: doc.images.map((id) => this.buildCdnUrl(id)),
      isActive: doc.isActive,
      position: doc.position,
      metadata: plain["metadata"] as Record<string, unknown> | undefined,
      fromPriceMinorUnits,
      currency,
      totalAvailableStock,
      inStock: totalAvailableStock > 0,
      createdAt: plain["createdAt"] as Date | undefined,
      updatedAt: plain["updatedAt"] as Date | undefined,
    };
  }

  // ─── Variant ────────────────────────────────────────────────────────────────

  async createVariant(
    dto: CreateVariantDto,
    ctx: ScopeContext,
  ): Promise<VariantDocument> {
    // Size chart validation — resolve the parent StoreProduct's country
    if (dto.attributes) {
      const parent = await this.storeProductModel
        .findById(new Types.ObjectId(dto.storeProductId))
        .exec();
      const countryId = parent ? String(parent.countryId) : "";
      if (countryId) {
        const problems = await this.sizeChartService.validateAttributes(
          countryId,
          dto.attributes,
        );
        if (problems.length > 0) {
          throw new ConflictException({
            code: "SIZE_CHART_VIOLATION",
            message: problems.join("; "),
          });
        }
      }
    }

    let doc: VariantDocument;
    try {
      doc = await this.variantModel.create({
        storeProductId: new Types.ObjectId(dto.storeProductId),
        storeId: new Types.ObjectId(dto.storeId),
        sku: dto.sku,
        isActive: dto.isActive !== false,
        attributes: dto.attributes
          ? new Map(Object.entries(dto.attributes))
          : undefined,
        ...(dto.weightGrams != null ? { weightGrams: dto.weightGrams } : {}),
      });
    } catch (err: unknown) {
      if ((err as { code?: number }).code === 11000) {
        throw new ConflictException(
          `A variant with SKU '${dto.sku}' already exists in this store`,
        );
      }
      throw err;
    }

    const variantId = doc._id as Types.ObjectId;

    // Resolve countryId: use dto.countryId, or fall back to the parent StoreProduct's countryId
    let resolvedCountryId: string | null = dto.countryId ?? null;
    if (!resolvedCountryId) {
      const parent = await this.storeProductModel
        .findById(new Types.ObjectId(dto.storeProductId))
        .exec();
      resolvedCountryId = parent ? String(parent.countryId) : null;
    }

    // Seed StockLevel when initialStock is provided
    if (
      resolvedCountryId &&
      dto.initialStock !== undefined &&
      dto.initialStock >= 0
    ) {
      await this.stockLevelModel
        .findOneAndUpdate(
          {
            storeId: new Types.ObjectId(dto.storeId),
            variantId,
          },
          {
            $setOnInsert: {
              storeId: new Types.ObjectId(dto.storeId),
              countryId: new Types.ObjectId(resolvedCountryId),
              variantId,
              onHand: dto.initialStock,
              reserved: 0,
              inTransit: 0,
              averageCost: 0,
              lowStockThreshold: null,
              preorderEnabled: dto.preorderEnabled ?? false,
              preorderLeadDays: dto.preorderLeadDays ?? null,
            },
          },
          { upsert: true, new: true },
        )
        .exec();
    } else if (dto.preorderEnabled) {
      // No initial stock but preorder flag requested — create a zero-stock level
      if (resolvedCountryId) {
        await this.stockLevelModel
          .findOneAndUpdate(
            { storeId: new Types.ObjectId(dto.storeId), variantId },
            {
              $setOnInsert: {
                storeId: new Types.ObjectId(dto.storeId),
                countryId: new Types.ObjectId(resolvedCountryId),
                variantId,
                onHand: 0,
                reserved: 0,
                inTransit: 0,
                averageCost: 0,
                lowStockThreshold: null,
                preorderEnabled: true,
                preorderLeadDays: dto.preorderLeadDays ?? null,
              },
            },
            { upsert: true, new: true },
          )
          .exec();
      }
    }

    // Seed StockItemPrice when initialPrice + initialCurrency are provided
    if (dto.initialPrice && dto.initialCurrency) {
      await this.stockItemPriceModel.create({
        storeId: new Types.ObjectId(dto.storeId),
        countryId: resolvedCountryId
          ? new Types.ObjectId(resolvedCountryId)
          : null,
        variantId,
        price: dto.initialPrice,
        currency: dto.initialCurrency,
        effectiveFrom: null,
        effectiveTo: null,
        createdBy: new Types.ObjectId(ctx.userId),
        createdAt: new Date(),
      });
    }

    return doc;
  }

  async getVariant(id: string, ctx: ScopeContext): Promise<VariantDocument> {
    const doc = await this.variantRepo.findOneScoped(
      { _id: new Types.ObjectId(id) },
      ctx,
    );
    if (!doc) throw new NotFoundException("Variant not found");
    return doc;
  }

  async updateVariant(
    id: string,
    dto: UpdateVariantDto,
    ctx: ScopeContext,
  ): Promise<VariantDocument> {
    const existing = await this.variantRepo.findOneScoped(
      { _id: new Types.ObjectId(id) },
      ctx,
    );
    if (!existing) throw new NotFoundException("Variant not found");

    // Size chart validation — resolve country via the parent StoreProduct
    if (dto.attributes) {
      const parentId = dto.storeProductId ?? String(existing.storeProductId);
      const parent = await this.storeProductModel
        .findById(new Types.ObjectId(parentId))
        .exec();
      const countryId = parent ? String(parent.countryId) : "";
      if (countryId) {
        const problems = await this.sizeChartService.validateAttributes(
          countryId,
          dto.attributes,
        );
        if (problems.length > 0) {
          throw new ConflictException({
            code: "SIZE_CHART_VIOLATION",
            message: problems.join("; "),
          });
        }
      }
    }

    const dtoRecord = dto as Record<string, unknown>;
    const updates: Record<string, unknown> = { ...dtoRecord };
    const rawAttrs = dtoRecord["attributes"] as
      Record<string, string> | undefined;
    if (rawAttrs) {
      updates["attributes"] = new Map(Object.entries(rawAttrs));
    }

    const doc = await this.variantModel
      .findByIdAndUpdate(id, { $set: updates }, { new: true })
      .exec();
    if (!doc) throw new NotFoundException("Variant not found");
    return doc;
  }

  // ─── Copy-to-store ──────────────────────────────────────────────────────────

  async copyToStore(
    masterProductId: string,
    targetStoreId: string,
    ctx: ScopeContext,
  ): Promise<{
    storeProduct: StoreProductDocument;
    variants: VariantDocument[];
  }> {
    const source = await this.storeProductRepo.findOneScoped(
      { masterProductId: new Types.ObjectId(masterProductId) },
      ctx,
    );
    if (!source) {
      throw new NotFoundException(
        `No StoreProduct found for masterProductId ${masterProductId} in your scope`,
      );
    }

    const sourceObj = (source.toObject ? source.toObject() : source) as Record<
      string,
      unknown
    >;

    const newStoreProduct = await this.storeProductModel.create({
      masterProductId: source.masterProductId,
      storeId: new Types.ObjectId(targetStoreId),
      countryId: source.countryId,
      name: sourceObj["name"],
      description: sourceObj["description"],
      images: (sourceObj["images"] as string[]) ?? [],
      isActive: (sourceObj["isActive"] as boolean) ?? true,
      position: (sourceObj["position"] as number) ?? 0,
      metadata: sourceObj["metadata"],
    });

    const sourceVariants = await this.variantModel
      .find({ storeProductId: source._id })
      .exec();

    const suffix = targetStoreId.toString().slice(-4);
    const duplicatedVariants = await Promise.all(
      sourceVariants.map(async (v) => {
        const variantObj = (
          v.toObject ? v.toObject() : (v as unknown)
        ) as Record<string, unknown>;
        try {
          return await this.variantModel.create({
            storeProductId: newStoreProduct._id,
            storeId: new Types.ObjectId(targetStoreId),
            sku: `${String(variantObj["sku"])}-${suffix}`,
            attributes: variantObj["attributes"],
            isActive: (variantObj["isActive"] as boolean) ?? true,
          });
        } catch (err: unknown) {
          if ((err as { code?: number }).code === 11000) {
            throw new ConflictException(
              `Variant SKU '${String(variantObj["sku"])}-${suffix}' already exists in target store`,
            );
          }
          throw err;
        }
      }),
    );

    return { storeProduct: newStoreProduct, variants: duplicatedVariants };
  }

  // ─── Stock/preorder settings ────────────────────────────────────────────────

  /**
   * Update preorder settings and low-stock threshold on the StockLevel row
   * for a given (variantId, storeId) pair. Creates the row if it doesn't
   * exist yet (zero stock, preorder enabled).
   */
  async updateVariantStockSettings(
    variantId: string,
    storeId: string,
    patch: {
      preorderEnabled?: boolean;
      preorderLeadDays?: number | null;
      lowStockThreshold?: number | null;
    },
  ): Promise<{ variantId: string; storeId: string } & typeof patch> {
    const $set: Record<string, unknown> = {};
    if (patch.preorderEnabled !== undefined)
      $set["preorderEnabled"] = patch.preorderEnabled;
    if (patch.preorderLeadDays !== undefined)
      $set["preorderLeadDays"] = patch.preorderLeadDays;
    if (patch.lowStockThreshold !== undefined)
      $set["lowStockThreshold"] = patch.lowStockThreshold;

    if (Object.keys($set).length === 0) {
      return { variantId, storeId, ...patch };
    }

    // Fetch the variant to resolve countryId for a possible upsert
    const variant = await this.variantModel
      .findById(new Types.ObjectId(variantId))
      .exec();
    const parent = variant
      ? await this.storeProductModel.findById(variant.storeProductId).exec()
      : null;
    const countryId = parent ? String(parent.countryId) : null;

    await this.stockLevelModel
      .findOneAndUpdate(
        {
          storeId: new Types.ObjectId(storeId),
          variantId: new Types.ObjectId(variantId),
        },
        {
          $set,
          $setOnInsert: {
            storeId: new Types.ObjectId(storeId),
            variantId: new Types.ObjectId(variantId),
            countryId: countryId ? new Types.ObjectId(countryId) : null,
            onHand: 0,
            reserved: 0,
            inTransit: 0,
            averageCost: 0,
          },
        },
        { upsert: true, new: true },
      )
      .exec();

    return { variantId, storeId, ...patch };
  }
}
