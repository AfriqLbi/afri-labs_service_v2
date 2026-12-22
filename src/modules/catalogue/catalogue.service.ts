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
import { ScopedMongooseRepository } from "../../core/scope/scoped-mongoose.repository";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CatalogueCacheService } from "./cache/catalogue-cache.service";
import { CreateMasterProductDto } from "./dto/create-master-product.dto";
import { UpdateMasterProductDto } from "./dto/update-master-product.dto";
import { CreateStoreProductDto } from "./dto/create-store-product.dto";
import { UpdateStoreProductDto } from "./dto/update-store-product.dto";
import { CreateVariantDto } from "./dto/create-variant.dto";
import { UpdateVariantDto } from "./dto/update-variant.dto";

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
    private readonly config: ConfigService,
    private readonly catalogueCache: CatalogueCacheService,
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

  // ─── Variant ────────────────────────────────────────────────────────────────

  async createVariant(
    dto: CreateVariantDto,
    _ctx: ScopeContext,
  ): Promise<VariantDocument> {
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

    // Build the update payload; convert attributes plain object → Map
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
    // Find source StoreProduct (scoped to caller)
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

    // Create new StoreProduct for the target store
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

    // Find all Variants for source StoreProduct
    const sourceVariants = await this.variantModel
      .find({ storeProductId: source._id })
      .exec();

    // Duplicate each variant for target store with new SKU suffix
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
