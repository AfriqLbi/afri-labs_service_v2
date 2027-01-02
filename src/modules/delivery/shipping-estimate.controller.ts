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
import { ErrorCode } from "../../shared/types/error-codes";

/**
 * V1-compatible shipping estimate endpoint.
 *
 * POST /api/v1/shipping/estimate
 *   Body: { address: { country, state?, postalCode? }, pickup?, orderValue? }
 *   Response: { type: "CALCULATED" | "QUOTE_REQUIRED" | "PICKUP" | "NO_ZONE",
 *               fee?: number, currency?: string }
 *
 * Algorithm:
 *   1. When pickup=true → return PICKUP immediately.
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
  ) {}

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
  }> {
    if (body.pickup) {
      // Find the first active pickup method to get the correct currency;
      // fall back to "NGN" if no pickup method exists.
      const pickupMethod = await this.deliveryMethodModel
        .findOne({ isActive: true, type: "store_pickup" })
        .exec();
      return {
        type: "PICKUP",
        currency: pickupMethod?.currency ?? "NGN",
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

    const orderValue = body.orderValue ?? 0;
    const weightGrams = body.weightGrams ?? 0;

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
