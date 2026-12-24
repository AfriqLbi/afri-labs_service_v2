import {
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
    const doc = await this.masterProductModel
      .findByIdAndUpdate(id, { $set: dto }, { new: true })
      .exec();
    if (!doc) throw new NotFoundException("MasterProduct not found");
    return doc;
  }

  // ─── StoreProduct ───────────────────────────────────────────────────────────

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

    // Category filter: requires a lookup on MasterProduct
    // We do a two-step query to keep it simple and avoid an aggregation pipeline
    if (query.category) {
      const matchingMasters = await this.masterProductModel
        .find({ category: query.category }, { _id: 1 })
        .exec();
      const masterIds = matchingMasters.map((m) => m._id);
      filter["masterProductId"] = { $in: masterIds };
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
  ): Promise<number | null> {
    const level = await this.stockLevelModel
      .findOne({ storeId: new Types.ObjectId(storeId), variantId })
      .exec();
    if (!level) return null;
    return Math.max(0, (level.onHand ?? 0) - (level.reserved ?? 0));
  }

  private async enrichVariant(
    variant: VariantDocument,
    storeId: string,
  ): Promise<VariantWithPriceAndStock> {
    const variantId = variant._id as Types.ObjectId;
    const [priceData, available] = await Promise.all([
      this.resolvePrice(storeId, variantId),
      this.resolveStock(storeId, variantId),
    ]);

    const attrs: Record<string, string> = {};
    if (variant.attributes instanceof Map) {
      for (const [k, v] of variant.attributes.entries()) attrs[k] = v;
    } else if (variant.attributes) {
      Object.assign(attrs, variant.attributes as Record<string, string>);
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
        const [priceData, available] = await Promise.all([
          this.resolvePrice(storeId, variantId),
          this.resolveStock(storeId, variantId),
        ]);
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
    _ctx: ScopeContext,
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

    try {
      const doc = await this.variantModel.create({
        ...dto,
        storeProductId: new Types.ObjectId(dto.storeProductId),
        storeId: new Types.ObjectId(dto.storeId),
        attributes: dto.attributes
          ? new Map(Object.entries(dto.attributes))
          : undefined,
      });
      return doc;
    } catch (err: unknown) {
      if ((err as { code?: number }).code === 11000) {
        throw new ConflictException(
          `A variant with SKU '${dto.sku}' already exists in this store`,
        );
      }
      throw err;
    }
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
}
