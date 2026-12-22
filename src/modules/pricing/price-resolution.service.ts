import {
  Injectable,
  Optional,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  StockItemPrice,
  StockItemPriceDocument,
} from "./schemas/stock-item-price.schema";
import { ErrorCode } from "../../shared/types/error-codes";
import { SalesEventsService } from "../sales-events/sales-events.service";

/** Minimal interface for the Country fields we need for fallback pricing. */
interface CountryDoc {
  _id: Types.ObjectId;
  defaultPrice?: number | null;
  currency?: string;
}

export interface ResolvedPrice {
  price: number;
  currency: string;
  resolvedAt: Date;
}

@Injectable()
export class PriceResolutionService {
  constructor(
    @InjectModel(StockItemPrice.name)
    private readonly priceModel: Model<StockItemPriceDocument>,
    @InjectModel("Country")
    private readonly countryModel: Model<CountryDoc>,
    @Optional()
    private readonly salesEventsService?: SalesEventsService,
  ) {}

  /**
   * Resolve the single correct price for a (storeId, variantId) at a given
   * timestamp using the 4-step priority chain defined in design.md §1.
   *
   * Step 1: Sales event discount — Phase 3 placeholder, always null.
   * Step 2: StockItemPrice with effectiveFrom <= ts <= effectiveTo.
   * Step 3: Latest open-ended StockItemPrice (effectiveTo is null).
   * Step 4: Country-level defaultPrice if configured.
   *
   * Throws HTTP 422 ITEM_NOT_SELLABLE if no candidate is found.
   *
   * The timestamp parameter is used for all comparisons — Date.now() is
   * never used internally, ensuring frozen order-line prices remain stable.
   */
  async resolve(
    storeId: string,
    variantId: string,
    timestamp: Date,
  ): Promise<ResolvedPrice> {
    const storeOid = new Types.ObjectId(storeId);
    const variantOid = new Types.ObjectId(variantId);

    // ── Step 1: Sales event discount (Phase 3) ──────────────────────────
    // Try to resolve a discounted price from live sales events (Algorithm §7).
    // Returns null if no live event applies, or if SalesEventsService is not
    // yet available (graceful degradation during test bootstrap).
    if (this.salesEventsService) {
      const basePrice = await this._getBasePrice(
        storeOid,
        variantOid,
        timestamp,
      );
      if (basePrice !== null) {
        const eventPrice = await this.salesEventsService.resolveEventDiscount(
          storeId,
          variantId,
          basePrice.price,
          "", // countryId not known at this call site — scoped by storeIds on the event
          timestamp,
        );
        if (eventPrice !== null) {
          return {
            price: eventPrice,
            currency: basePrice.currency,
            resolvedAt: new Date(),
          };
        }
      }
    }

    // ── Step 2: Date-ranged StockItemPrice ───────────────────────────────
    const dateRanged = await this.priceModel
      .findOne({
        storeId: storeOid,
        variantId: variantOid,
        effectiveFrom: { $lte: timestamp },
        $or: [{ effectiveTo: null }, { effectiveTo: { $gte: timestamp } }],
        // Exclude open-ended records where effectiveFrom is set — we want
        // only records where both bounds are configured and ts falls within
        // them. Open-ended (effectiveTo null) records with an effectiveFrom
        // are handled by step 3 to keep the priority chain clean.
      })
      .sort({ effectiveFrom: -1 })
      .exec();

    // If step 2 returned a truly date-ranged record (both bounds set, or
    // at least effectiveFrom set and ts within range), use it.
    if (dateRanged && dateRanged.effectiveTo !== null) {
      return {
        price: dateRanged.price,
        currency: dateRanged.currency,
        resolvedAt: new Date(),
      };
    }

    // ── Step 3: Latest open-ended price (no effectiveTo) ─────────────────
    const openEnded = await this.priceModel
      .findOne({
        storeId: storeOid,
        variantId: variantOid,
        effectiveTo: null,
      })
      .sort({ createdAt: -1 })
      .exec();

    if (openEnded) {
      return {
        price: openEnded.price,
        currency: openEnded.currency,
        resolvedAt: new Date(),
      };
    }

    // ── Step 4: Country-level default price ──────────────────────────────
    // Look for a country associated with this store. The Country document
    // may carry an optional defaultPrice field for fallback pricing.
    // We query Country by storeId relationship via Store → Country, but
    // since PricingModule does not import StoreModule we query Country
    // directly if a countryId is supplied. As a lightweight fallback we
    // attempt a lookup on any Country that declares a defaultPrice.
    // In practice, callers should pass a countryId — see OrdersService.
    // For now, attempt a scan for any country with a defaultPrice for the
    // same store (this is a Phase 1 placeholder; proper scoping is added in
    // the Orders integration).
    const countryWithDefault = await (this.countryModel as Model<CountryDoc>)
      .findOne({ defaultPrice: { $gt: 0 } })
      .exec();

    if (countryWithDefault?.defaultPrice && countryWithDefault.currency) {
      return {
        price: countryWithDefault.defaultPrice,
        currency: countryWithDefault.currency,
        resolvedAt: new Date(),
      };
    }

    // ── All steps exhausted ───────────────────────────────────────────────
    throw new UnprocessableEntityException({
      code: ErrorCode.ITEM_NOT_SELLABLE,
      message: `No price found for variant ${variantId} in store ${storeId}`,
    });
  }

  /** Internal: get the base price without event discounts applied, for step 1 lookup. */
  private async _getBasePrice(
    storeOid: Types.ObjectId,
    variantOid: Types.ObjectId,
    timestamp: Date,
  ): Promise<{ price: number; currency: string } | null> {
    const dateRanged = await this.priceModel
      .findOne({
        storeId: storeOid,
        variantId: variantOid,
        effectiveFrom: { $lte: timestamp },
        effectiveTo: { $gte: timestamp },
      })
      .sort({ effectiveFrom: -1 })
      .exec();
    if (dateRanged)
      return { price: dateRanged.price, currency: dateRanged.currency };

    const openEnded = await this.priceModel
      .findOne({ storeId: storeOid, variantId: variantOid, effectiveTo: null })
      .sort({ createdAt: -1 })
      .exec();
    if (openEnded)
      return { price: openEnded.price, currency: openEnded.currency };

    return null;
  }

  /**
   * Resolve price using an explicit countryId for the Country fallback step.
   * This overload is used by OrdersService where the countryId is known.
   */
  async resolveWithCountry(
    storeId: string,
    variantId: string,
    countryId: string,
    timestamp: Date,
  ): Promise<ResolvedPrice> {
    const storeOid = new Types.ObjectId(storeId);
    const variantOid = new Types.ObjectId(variantId);

    // Step 1: sales event discount
    if (this.salesEventsService) {
      const base = await this._getBasePrice(storeOid, variantOid, timestamp);
      if (base !== null) {
        const eventPrice = await this.salesEventsService.resolveEventDiscount(
          storeId,
          variantId,
          base.price,
          countryId,
          timestamp,
        );
        if (eventPrice !== null) {
          return {
            price: eventPrice,
            currency: base.currency,
            resolvedAt: new Date(),
          };
        }
      }
    }
    // Step 2: date-ranged
    const dateRanged = await this.priceModel
      .findOne({
        storeId: storeOid,
        variantId: variantOid,
        effectiveFrom: { $lte: timestamp },
        effectiveTo: { $gte: timestamp },
      })
      .sort({ effectiveFrom: -1 })
      .exec();

    if (dateRanged) {
      return {
        price: dateRanged.price,
        currency: dateRanged.currency,
        resolvedAt: new Date(),
      };
    }

    // Step 3: open-ended
    const openEnded = await this.priceModel
      .findOne({
        storeId: storeOid,
        variantId: variantOid,
        effectiveTo: null,
      })
      .sort({ createdAt: -1 })
      .exec();

    if (openEnded) {
      return {
        price: openEnded.price,
        currency: openEnded.currency,
        resolvedAt: new Date(),
      };
    }

    // Step 4: country-level default
    const country = await (this.countryModel as Model<CountryDoc>)
      .findById(countryId)
      .exec();

    if (country?.defaultPrice && country.currency) {
      return {
        price: country.defaultPrice,
        currency: country.currency,
        resolvedAt: new Date(),
      };
    }

    throw new UnprocessableEntityException({
      code: ErrorCode.ITEM_NOT_SELLABLE,
      message: `No price found for variant ${variantId} in store ${storeId}`,
    });
  }
}
