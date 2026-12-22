import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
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
import { ScopeContext } from "../../shared/types/scope-context.types";
import { DeliveryAddressDto } from "./dto/calculate-fee.dto";
import { CreateDeliveryMethodDto } from "./dto/create-delivery-method.dto";
import { UpdateDeliveryMethodDto } from "./dto/update-delivery-method.dto";
import { CreateDeliveryZoneDto } from "./dto/create-delivery-zone.dto";
import { UpdateDeliveryZoneDto } from "./dto/update-delivery-zone.dto";

/**
 * DeliveryService
 *
 * Owns the fee-calculation algorithm for delivery zones (Requirements 6.3,
 * 6.4, 6.5) and CRUD for DeliveryMethod / DeliveryZone documents.
 *
 * Key design decisions (from design.md § DeliveryModule):
 *   - Zones are evaluated in ascending `sortOrder`; the first match wins.
 *   - Free-delivery threshold is checked before zone evaluation.
 *   - All monetary outputs are non-negative integers in minor currency units.
 *   - If no zone matches, `NO_DELIVERY_ZONE_MATCH` (HTTP 422) is thrown.
 *   - No DELETE endpoint: HTTP 405 is enforced at the controller layer.
 */
@Injectable()
export class DeliveryService {
  constructor(
    @InjectModel(DeliveryMethod.name)
    private readonly deliveryMethodModel: Model<DeliveryMethodDocument>,
    @InjectModel(DeliveryZone.name)
    private readonly deliveryZoneModel: Model<DeliveryZoneDocument>,
  ) {}

  // ─── Fee Calculation ────────────────────────────────────────────────────────

  /**
   * Calculate the delivery fee for a given method, address, weight, and order
   * value (Requirements 6.3, 6.4, 6.5; design.md Fee Calculation Algorithm).
   *
   * Algorithm:
   *   1. Fetch DeliveryMethod; verify `isActive = true`.
   *   2. If `freeDeliveryThresholdMinorUnits != null` and
   *      `orderValueMinorUnits >= threshold` → return 0.
   *   3. Fetch DeliveryZones sorted by `sortOrder` ASC.
   *   4. For each zone, check whether the delivery address matches.
   *      On first match, compute the fee from `feeRule` and return
   *      `Math.max(0, fee)`.
   *   5. If no zone matches → throw HTTP 422 `NO_DELIVERY_ZONE_MATCH`.
   *
   * @param deliveryMethodId      ObjectId string of the DeliveryMethod.
   * @param deliveryAddress       Address fields used for zone matching.
   * @param weightGrams           Shipment weight in grams (non-negative integer).
   * @param orderValueMinorUnits  Order value in minor currency units (non-negative integer).
   * @returns                     Non-negative integer fee in minor currency units.
   */
  async calculateFee(
    deliveryMethodId: string,
    deliveryAddress: DeliveryAddressDto,
    weightGrams: number,
    orderValueMinorUnits: number,
  ): Promise<number> {
    // ── Step 1: Fetch and validate the delivery method ─────────────────────
    const method = await this.deliveryMethodModel
      .findById(new Types.ObjectId(deliveryMethodId))
      .exec();

    if (!method) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `DeliveryMethod ${deliveryMethodId} not found`,
      });
    }

    if (!method.isActive) {
      throw new UnprocessableEntityException({
        code: ErrorCode.NOT_FOUND,
        message: `DeliveryMethod ${deliveryMethodId} is not active`,
      });
    }

    // ── Step 2: Free-delivery threshold check (Requirement 6.4) ───────────
    if (
      method.freeDeliveryThresholdMinorUnits !== null &&
      method.freeDeliveryThresholdMinorUnits !== undefined &&
      orderValueMinorUnits >= method.freeDeliveryThresholdMinorUnits
    ) {
      return 0;
    }

    // ── Step 3: Fetch zones sorted by sortOrder ASC ───────────────────────
    const zones = await this.deliveryZoneModel
      .find({ deliveryMethodId: new Types.ObjectId(deliveryMethodId) })
      .sort({ sortOrder: 1 })
      .exec();

    // ── Step 4: First-match zone evaluation ──────────────────────────────
    for (const zone of zones) {
      if (
        this.addressMatchesZone(
          zone.matchType,
          zone.matchValues,
          deliveryAddress,
        )
      ) {
        const fee = this.computeFee(zone, weightGrams, orderValueMinorUnits);
        return Math.max(0, fee);
      }
    }

    // ── Step 5: No zone matched ───────────────────────────────────────────
    throw new UnprocessableEntityException({
      code: ErrorCode.NO_DELIVERY_ZONE_MATCH,
      message:
        "No delivery zone matches the provided address for the selected delivery method",
    });
  }

  // ─── Zone Matching ──────────────────────────────────────────────────────────

  /**
   * Check whether a delivery address matches any value in a zone's
   * `matchValues` array for the given `matchType`.
   *
   * Match is case-insensitive string equality for all three match types.
   * For `postal_prefix`, the address postal code must start with the value.
   */
  private addressMatchesZone(
    matchType: ZoneMatchType,
    matchValues: string[],
    address: DeliveryAddressDto,
  ): boolean {
    if (!matchValues || matchValues.length === 0) {
      return false;
    }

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

  // ─── Fee Computation ────────────────────────────────────────────────────────

  /**
   * Apply the zone's feeRule to produce a fee integer (before the Math.max(0)
   * guard applied by the caller).
   *
   * fee rule types:
   *   - `flat`         → `flatFee`
   *   - `weight_based` → `Math.ceil(weightGrams / 1000) * perKgFee`
   *   - `value_based`  → `Math.round(orderValueMinorUnits * percentOfValue / 10_000)`
   */
  private computeFee(
    zone: DeliveryZoneDocument,
    weightGrams: number,
    orderValueMinorUnits: number,
  ): number {
    const rule = zone.feeRule;

    switch (rule.type) {
      case "flat":
        return rule.flatFee ?? 0;

      case "weight_based": {
        const wholeKg = Math.ceil(weightGrams / 1000);
        return wholeKg * (rule.perKgFee ?? 0);
      }

      case "value_based":
        return Math.round(
          (orderValueMinorUnits * (rule.percentOfValue ?? 0)) / 10_000,
        );

      default:
        return 0;
    }
  }

  // ─── CRUD: DeliveryMethod ───────────────────────────────────────────────────

  /**
   * Fetch a single DeliveryMethod by its ObjectId string.
   * Throws NotFoundException when no document exists.
   */
  async findMethodById(id: string): Promise<DeliveryMethodDocument> {
    const doc = await this.deliveryMethodModel
      .findById(new Types.ObjectId(id))
      .exec();

    if (!doc) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `DeliveryMethod ${id} not found`,
      });
    }

    return doc;
  }

  /**
   * List all DeliveryMethods for a country (optionally filtered to active only).
   */
  async findMethods(
    countryId: string,
    activeOnly = false,
  ): Promise<DeliveryMethodDocument[]> {
    const filter: Record<string, unknown> = {
      countryId: new Types.ObjectId(countryId),
    };

    if (activeOnly) {
      filter["isActive"] = true;
    }

    return this.deliveryMethodModel.find(filter).exec();
  }

  // ─── CRUD: DeliveryZone ─────────────────────────────────────────────────────

  /**
   * Fetch a single DeliveryZone by its ObjectId string.
   * Throws NotFoundException when no document exists.
   */
  async findZoneById(id: string): Promise<DeliveryZoneDocument> {
    const doc = await this.deliveryZoneModel
      .findById(new Types.ObjectId(id))
      .exec();

    if (!doc) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `DeliveryZone ${id} not found`,
      });
    }

    return doc;
  }

  /**
   * List all DeliveryZones for a delivery method, sorted by `sortOrder` ASC.
   */
  async findZonesByMethod(
    deliveryMethodId: string,
  ): Promise<DeliveryZoneDocument[]> {
    return this.deliveryZoneModel
      .find({ deliveryMethodId: new Types.ObjectId(deliveryMethodId) })
      .sort({ sortOrder: 1 })
      .exec();
  }

  // ─── CRUD: Create / Update ──────────────────────────────────────────────────

  /**
   * Create a new DeliveryMethod document (Requirements 6.1, 6.6).
   *
   * Scope guard: `country_manager` callers must have `dto.countryId` in their
   * `ctx.countryIds`. `super_admin` callers bypass this check.
   */
  async createMethod(
    dto: CreateDeliveryMethodDto,
    ctx: ScopeContext,
  ): Promise<DeliveryMethodDocument> {
    if (!ctx.roles.includes("super_admin")) {
      if (!ctx.countryIds.includes(dto.countryId)) {
        throw new ForbiddenException({
          code: ErrorCode.SCOPE_VIOLATION,
          message:
            "You can only create delivery methods for countries within your scope",
        });
      }
    }

    const doc = await this.deliveryMethodModel.create({
      ...dto,
      countryId: new Types.ObjectId(dto.countryId),
      companyId: new Types.ObjectId(dto.companyId),
    });

    return doc;
  }

  /**
   * Update an existing DeliveryMethod document (Requirements 6.1, 6.6).
   *
   * Scope guard: `country_manager` callers must have the method's `countryId`
   * in their `ctx.countryIds`. `super_admin` callers bypass this check.
   */
  async updateMethod(
    id: string,
    updates: UpdateDeliveryMethodDto,
    ctx: ScopeContext,
  ): Promise<DeliveryMethodDocument> {
    const existing = await this.findMethodById(id);

    if (!ctx.roles.includes("super_admin")) {
      if (!ctx.countryIds.includes(String(existing.countryId))) {
        throw new ForbiddenException({
          code: ErrorCode.SCOPE_VIOLATION,
          message:
            "You can only update delivery methods for countries within your scope",
        });
      }
    }

    const doc = await this.deliveryMethodModel
      .findByIdAndUpdate(
        new Types.ObjectId(id),
        { $set: updates },
        { new: true },
      )
      .exec();

    if (!doc) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `DeliveryMethod ${id} not found`,
      });
    }

    return doc;
  }

  /**
   * Create a new DeliveryZone linked to an existing DeliveryMethod (Requirements 6.2, 6.6).
   *
   * Scope guard: `country_manager` callers must have the parent method's
   * `countryId` in their `ctx.countryIds`. `super_admin` callers bypass this check.
   */
  async createZone(
    dto: CreateDeliveryZoneDto,
    ctx: ScopeContext,
  ): Promise<DeliveryZoneDocument> {
    // Fetch the parent method to resolve its countryId for the scope check.
    const method = await this.findMethodById(dto.deliveryMethodId);

    if (!ctx.roles.includes("super_admin")) {
      if (!ctx.countryIds.includes(String(method.countryId))) {
        throw new ForbiddenException({
          code: ErrorCode.SCOPE_VIOLATION,
          message:
            "You can only create delivery zones for countries within your scope",
        });
      }
    }

    const doc = await this.deliveryZoneModel.create({
      ...dto,
      deliveryMethodId: new Types.ObjectId(dto.deliveryMethodId),
      countryId: new Types.ObjectId(dto.countryId),
    });

    return doc;
  }

  /**
   * Update an existing DeliveryZone document (Requirements 6.2, 6.6).
   *
   * Scope guard: `country_manager` callers must have the zone's parent method
   * `countryId` in their `ctx.countryIds`. `super_admin` callers bypass this check.
   */
  async updateZone(
    id: string,
    updates: UpdateDeliveryZoneDto,
    ctx: ScopeContext,
  ): Promise<DeliveryZoneDocument> {
    const existing = await this.findZoneById(id);

    if (!ctx.roles.includes("super_admin")) {
      // Resolve countryId from the parent method for the scope check.
      const method = await this.findMethodById(
        String(existing.deliveryMethodId),
      );

      if (!ctx.countryIds.includes(String(method.countryId))) {
        throw new ForbiddenException({
          code: ErrorCode.SCOPE_VIOLATION,
          message:
            "You can only update delivery zones for countries within your scope",
        });
      }
    }

    const doc = await this.deliveryZoneModel
      .findByIdAndUpdate(
        new Types.ObjectId(id),
        { $set: updates },
        { new: true },
      )
      .exec();

    if (!doc) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `DeliveryZone ${id} not found`,
      });
    }

    return doc;
  }
}
