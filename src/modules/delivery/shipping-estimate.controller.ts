import { Body, Controller, Post, HttpCode, HttpStatus } from "@nestjs/common";
import { ApiTags, ApiOperation, ApiCreatedResponse } from "@nestjs/swagger";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Public } from "../../shared/decorators/public.decorator";
import { DeliveryService } from "./delivery.service";
import {
  DeliveryMethod,
  DeliveryMethodDocument,
} from "./schemas/delivery-method.schema";
import {
  DeliveryZone,
  DeliveryZoneDocument,
} from "./schemas/delivery-zone.schema";
import { Cart, CartDocument } from "../cart/schemas/cart.schema";
import { Variant, VariantDocument } from "../catalogue/schemas/variant.schema";
import { ErrorCode } from "../../shared/types/error-codes";

/**
 * V1-compatible shipping estimate endpoint.
 *
 * POST /api/v1/shipping/estimate
 *   Body: { address: { country, state?, postalCode? }, pickup?,
 *           orderValue?, cartId?, weightGrams? }
 *   Response: { type: "CALCULATED" | "QUOTE_REQUIRED" | "PICKUP" | "NO_ZONE",
 *               fee?: number, currency?: string, methodId?, methodName? }
 *
 * Weight resolution (authoritative server-side):
 *   - When `cartId` resolves to a cart whose variants carry weights, the cart's
 *     total weight (variant.weightGrams × qty, summed) is used. Client-sent
 *     `weightGrams` is only a fallback for callers without a cart, because
 *     client-side cart metadata can be stale or missing.
 *   - `orderValue` must be the order subtotal in MINOR currency units — the
 *     same unit as DeliveryMethod.freeDeliveryThresholdMinorUnits, which
 *     DeliveryService.calculateFee compares it against.
 *
 * Algorithm:
 *   1. When pickup=true → return PICKUP immediately (currency resolved from a
 *      pickup method that serves the request country when one exists).
 *   2. Find the first active DeliveryMethod for the given country ISO code.
 *   3. Try calculateFee for each method in sort order. First success → CALCULATED.
 *   4. If no zone matches → QUOTE_REQUIRED.
 *   5. If no active methods at all → NO_ZONE.
 */
@ApiTags("Shipping")
@Controller("shipping")
export class ShippingEstimateController {
  constructor(
    private readonly deliveryService: DeliveryService,
    @InjectModel(DeliveryMethod.name)
    private readonly deliveryMethodModel: Model<DeliveryMethodDocument>,
    @InjectModel(DeliveryZone.name)
    private readonly deliveryZoneModel: Model<DeliveryZoneDocument>,
    @InjectModel(Cart.name)
    private readonly cartModel: Model<CartDocument>,
    @InjectModel(Variant.name)
    private readonly variantModel: Model<VariantDocument>,
  ) {}

  /**
   * Sum variant weights across a cart's lines. Variant records are the
   * authoritative source: a variant without weightGrams contributes 0.
   */
  private async cartWeightGrams(cartId: string): Promise<number | null> {
    if (!Types.ObjectId.isValid(cartId)) return null;
    const cart = await this.cartModel
      .findById(new Types.ObjectId(cartId))
      .exec();
    if (!cart || cart.items.length === 0) return null;

    const variantIds = cart.items.map((item) => item.variantId);
    const variants = await this.variantModel
      .find({ _id: { $in: variantIds } })
      .select("weightGrams")
      .exec();
    const weights = new Map(
      variants.map((v) => [String(v._id), v.weightGrams ?? 0]),
    );

    let total = 0;
    for (const item of cart.items) {
      total += (weights.get(String(item.variantId)) ?? 0) * item.qty;
    }
    return total > 0 ? total : null;
  }

  /**
   * Resolve the currency reported for a PICKUP estimate. Prefer a method whose
   * zones actually serve the request country (matching the country_code zone
   * rule used for delivery), then any active pickup method, then "NGN".
   */
  private async pickupCurrency(country: string): Promise<string> {
    if (country) {
      const zones = await this.deliveryZoneModel
        .find({ matchType: "country_code", matchValues: country })
        .select("deliveryMethodId")
        .limit(50)
        .exec();
      const methodIds = zones
        .map((z) => z.deliveryMethodId)
        .filter((id) => id != null);
      if (methodIds.length > 0) {
        const methods = await this.deliveryMethodModel
          .find({ _id: { $in: methodIds }, isActive: true })
          .sort({ sortOrder: 1 })
          .limit(10)
          .exec();
        const preferred =
          methods.find((m) => m.type === "store_pickup") ?? methods[0];
        if (preferred?.currency) return preferred.currency;
      }
    }

    const pickupMethod = await this.deliveryMethodModel
      .findOne({ isActive: true, type: "store_pickup" })
      .exec();
    return pickupMethod?.currency ?? "NGN";
  }

  @Public()
  @Post("estimate")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Estimate shipping fee for a delivery address" })
  @ApiCreatedResponse({ description: "Shipping estimate result" })
  async estimate(
    @Body()
    body: {
      address?: { country?: string; state?: string; postalCode?: string };
      pickup?: boolean;
      orderValue?: number;
      cartId?: string;
      weightGrams?: number;
    },
  ): Promise<{
    type: "CALCULATED" | "QUOTE_REQUIRED" | "PICKUP" | "NO_ZONE";
    fee?: number;
    currency?: string;
    methodId?: string;
    methodName?: string;
    chargeableWeightGrams?: number;
  }> {
    if (body.pickup) {
      return {
        type: "PICKUP",
        currency: await this.pickupCurrency(body.address?.country ?? ""),
      };
    }

    const country = body.address?.country ?? "";
    if (!country) {
      return { type: "QUOTE_REQUIRED" };
    }

    // Find active delivery methods that have zones for this country ISO.
    // We use a raw query because DeliveryService.findMethods requires a
    // MongoDB ObjectId countryId (the v1 compat layer works off ISO codes).
    const methods = await this.deliveryMethodModel
      .find({ isActive: true })
      .sort({ sortOrder: 1 })
      .limit(10)
      .exec();

    if (methods.length === 0) {
      return { type: "NO_ZONE" };
    }

    const addressDto = {
      countryCode: country,
      region: body.address?.state ?? "",
      postalCode: body.address?.postalCode ?? "",
    };

    // `orderValue` is expected in minor currency units — see class docblock.
    const orderValue = body.orderValue ?? 0;

    // Server-side cart weight wins over the client-provided figure; the client
    // value only applies when no cart resolves (guest flows without a cart id).
    const cartWeight = body.cartId
      ? await this.cartWeightGrams(body.cartId)
      : null;
    const weightGrams = cartWeight ?? body.weightGrams ?? 0;

    for (const method of methods) {
      try {
        const fee = await this.deliveryService.calculateFee(
          String((method as unknown as { _id: Types.ObjectId })._id),
          addressDto,
          weightGrams,
          orderValue,
        );
        return {
          type: "CALCULATED",
          fee,
          currency: method.currency ?? "NGN",
          methodId: String((method as unknown as { _id: Types.ObjectId })._id),
          methodName: method.name,
          chargeableWeightGrams: weightGrams,
        };
      } catch (err: unknown) {
        const code = (err as { response?: { code?: string } })?.response?.code;
        if (code === ErrorCode.NO_DELIVERY_ZONE_MATCH) {
          continue;
        }
        throw err;
      }
    }

    return { type: "QUOTE_REQUIRED" };
  }
}
