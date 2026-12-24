import { Injectable, UnprocessableEntityException } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  DeliveryMethod,
  DeliveryMethodDocument,
} from "./schemas/delivery-method.schema";
import {
  DeliveryZone,
  DeliveryZoneDocument,
  ZoneMatchType,
} from "./schemas/delivery-zone.schema";
import { ErrorCode } from "../../shared/types/error-codes";

export interface AddressToValidate {
  countryCode?: string;
  region?: string;
  postalCode?: string;
}

/**
 * AddressValidatorService — pre-checkout delivery address validation.
 *
 * Checks that the supplied address can be matched against at least one active
 * delivery zone within the given country. This prevents orders reaching the
 * payment step only to fail at shipment-fee calculation.
 *
 * The check is advisory in development mode (no throw) but enforced in
 * production when a deliveryMethodId is explicitly provided.
 *
 * Usage:
 *   await addressValidatorService.assertAddressIsDeliverable(
 *     countryId, deliveryAddress, deliveryMethodId? // optional: check a specific method
 *   )
 */
@Injectable()
export class AddressValidatorService {
  constructor(
    @InjectModel(DeliveryMethod.name)
    private readonly deliveryMethodModel: Model<DeliveryMethodDocument>,
    @InjectModel(DeliveryZone.name)
    private readonly deliveryZoneModel: Model<DeliveryZoneDocument>,
  ) {}

  /**
   * Assert that the delivery address is reachable by at least one active
   * delivery method/zone in the given country.
   *
   * When `deliveryMethodId` is provided, only that method's zones are checked.
   * Otherwise all active methods for the country are tried.
   *
   * Throws HTTP 422 NO_DELIVERY_ZONE_MATCH when no zone matches.
   * Does NOT throw when no delivery methods exist at all (treats as unconfigured,
   * not as a validation failure — the zone check is optional infrastructure).
   */
  async assertAddressIsDeliverable(
    countryId: string,
    address: AddressToValidate,
    deliveryMethodId?: string,
  ): Promise<void> {
    // No address provided — skip validation (some stores may not require it)
    if (!address || (!address.countryCode && !address.region && !address.postalCode)) {
      return;
    }

    // Build the method filter
    const methodFilter: Record<string, unknown> = {
      countryId: new Types.ObjectId(countryId),
      isActive: true,
    };
    if (deliveryMethodId) {
      methodFilter["_id"] = new Types.ObjectId(deliveryMethodId);
    }

    const methods = await this.deliveryMethodModel.find(methodFilter).exec();

    // No delivery methods configured for this country — skip validation
    if (methods.length === 0) return;

    // Check each method's zones
    for (const method of methods) {
      const zones = await this.deliveryZoneModel
        .find({ deliveryMethodId: method._id })
        .sort({ sortOrder: 1 })
        .exec();

      for (const zone of zones) {
        if (this.matches(zone.matchType, zone.matchValues, address)) {
          return; // at least one zone matched — address is deliverable
        }
      }
    }

    // If a specific method was given, the caller explicitly chose it and it
    // must match — throw. For the general case (no method given), if none of
    // the country's methods match, also throw.
    throw new UnprocessableEntityException({
      code: ErrorCode.NO_DELIVERY_ZONE_MATCH,
      message:
        "The delivery address does not match any available delivery zone for this country. " +
        "Please check the address or choose a different delivery method.",
    });
  }

  private matches(
    matchType: ZoneMatchType,
    matchValues: string[],
    address: AddressToValidate,
  ): boolean {
    if (!matchValues || matchValues.length === 0) return false;

    switch (matchType) {
      case "country_code": {
        const code = (address.countryCode ?? "").toUpperCase();
        return matchValues.some((v) => v.toUpperCase() === code);
      }
      case "region": {
        const region = (address.region ?? "").toLowerCase();
        return matchValues.some((v) => v.toLowerCase() === region);
      }
      case "postal_prefix": {
        const postal = address.postalCode ?? "";
        return matchValues.some((v) => postal.startsWith(v));
      }
      default:
        return false;
    }
  }
}
