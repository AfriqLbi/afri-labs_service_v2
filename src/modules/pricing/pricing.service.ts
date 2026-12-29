import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  StockItemPrice,
  StockItemPriceDocument,
} from "./schemas/stock-item-price.schema";
import { CreatePriceDto } from "./dto/create-price.dto";
import { AuditService } from "../../core/audit/audit.service";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { ErrorCode } from "../../shared/types/error-codes";
import {
  StockLevel,
  StockLevelDocument,
} from "../inventory/schemas/stock-level.schema";
import {
  StoreProduct,
  StoreProductDocument,
} from "../catalogue/schemas/store-product.schema";
import { CatalogueCacheService } from "../catalogue/cache/catalogue-cache.service";

export interface CreatePriceResult {
  stockItemPrice: StockItemPriceDocument;
  belowCost?: true;
}

@Injectable()
export class PricingService {
  constructor(
    @InjectModel(StockItemPrice.name)
    private readonly priceModel: Model<StockItemPriceDocument>,
    @InjectModel(StockLevel.name)
    private readonly stockLevelModel: Model<StockLevelDocument>,
    @InjectModel(StoreProduct.name)
    private readonly storeProductModel: Model<StoreProductDocument>,
    private readonly catalogueCache: CatalogueCacheService,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Insert a new StockItemPrice record (append-only — never updates existing).
   * Returns the created document and an optional `belowCost: true` advisory flag
   * when the new price is strictly less than the current averageCost for that SKU.
   */
  async createPrice(
    dto: CreatePriceDto,
    ctx: ScopeContext,
  ): Promise<CreatePriceResult> {
    // Scope check: non-super_admin callers may only set prices for stores
    // within their own storeIds claim.
    if (
      !ctx.roles.includes("super_admin") &&
      !ctx.storeIds.includes(dto.storeId)
    ) {
      throw new ForbiddenException({
        code: ErrorCode.SCOPE_VIOLATION,
        message: `Store ${dto.storeId} is outside your assigned scope`,
      });
    }

    const priceDoc = await this.priceModel.create({
      storeId: new Types.ObjectId(dto.storeId),
      countryId: null, // countryId is derived at order time; not required on price creation
      variantId: new Types.ObjectId(dto.variantId),
      price: dto.price,
      currency: dto.currency,
      effectiveFrom: dto.effectiveFrom ? new Date(dto.effectiveFrom) : null,
      effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : null,
      createdBy: new Types.ObjectId(ctx.userId),
    });

    // Fire-and-forget audit event
    this.auditService.enqueue({
      entity: "StockItemPrice",
      entityId: String(priceDoc._id),
      action: "price_changed",
      actorId: ctx.userId,
      storeId: dto.storeId,
      after: { price: dto.price, currency: dto.currency },
    });

    // Phase 4: invalidate the cached product page for this variant's
    // StoreProduct slug (Requirement 51.3)
    try {
      const storeProduct = await this.storeProductModel
        .findOne({ storeId: new Types.ObjectId(dto.storeId) })
        .sort({ updatedAt: -1 })
        .exec();
      if (storeProduct?.slug) {
        await this.catalogueCache.invalidate(
          String(storeProduct.storeId),
          String(storeProduct.slug),
        );
      }
    } catch {
      // Cache invalidation must never fail the price write
    }

    // Check averageCost for the belowCost advisory flag
    const stockLevel = await this.stockLevelModel
      .findOne({
        storeId: new Types.ObjectId(dto.storeId),
        variantId: new Types.ObjectId(dto.variantId),
      })
      .exec();

    const result: CreatePriceResult = { stockItemPrice: priceDoc };
    if (stockLevel && dto.price < stockLevel.averageCost) {
      result.belowCost = true;
    }

    return result;
  }

  /**
   * Return the full price history for a (storeId, variantId) pair,
   * most recent first. Non-super_admin callers may only read price history
   * for stores within their storeIds scope.
   */
  async listPriceHistory(
    storeId: string,
    variantId: string,
    ctx: ScopeContext,
  ): Promise<StockItemPriceDocument[]> {
    if (!ctx.roles.includes("super_admin") && !ctx.storeIds.includes(storeId)) {
      throw new ForbiddenException({
        code: ErrorCode.SCOPE_VIOLATION,
        message: `Store ${storeId} is outside your assigned scope`,
      });
    }
    return this.priceModel
      .find({
        storeId: new Types.ObjectId(storeId),
        variantId: new Types.ObjectId(variantId),
      })
      .sort({ createdAt: -1 })
      .exec();
  }

  /**
   * Retrieve a single price record by id.
   * Used internally — not exposed as a public update/delete path.
   */
  async getPriceById(id: string): Promise<StockItemPriceDocument> {
    const doc = await this.priceModel.findById(id).exec();
    if (!doc) throw new NotFoundException("StockItemPrice not found");
    return doc;
  }

  // ─── Intentionally no updatePrice() or deletePrice() methods ─────────────
  // The collection is append-only by design (Requirement 17.2 / Property 19).
  // HTTP 405 is returned at the controller level for PATCH / DELETE requests.
}
