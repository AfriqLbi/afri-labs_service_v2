import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type DeliveryZoneDocument = DeliveryZone & Document;

export const ZONE_MATCH_TYPE_VALUES = [
  "country_code",
  "region",
  "postal_prefix",
] as const;

export type ZoneMatchType = (typeof ZONE_MATCH_TYPE_VALUES)[number];

export const FEE_RULE_TYPE_VALUES = [
  "flat",
  "weight_based",
  "value_based",
] as const;

export type FeeRuleType = (typeof FEE_RULE_TYPE_VALUES)[number];

/**
 * Embedded fee rule sub-document.
 *
 * Exactly one of `flatFee`, `perKgFee`, or `percentOfValue` should be
 * populated, matching the value of `type`:
 *   - `flat`         → `flatFee` (integer, minor units)
 *   - `weight_based` → `perKgFee` (integer, minor units per kg)
 *   - `value_based`  → `percentOfValue` (integer, basis points; 1% = 100)
 *
 * Service-layer validation enforces the matching rule at write time.
 */
@Schema({ _id: false })
export class FeeRule {
  @Prop({ type: String, enum: FEE_RULE_TYPE_VALUES, required: true })
  type!: FeeRuleType;

  /** Flat fee in minor currency units. Populated when type = 'flat'. */
  @Prop({ type: Number, default: null, min: 0 })
  flatFee!: number | null;

  /**
   * Per-kilogram fee in minor currency units.
   * Populated when type = 'weight_based'.
   * Applied as: Math.ceil(weightGrams / 1000) * perKgFee
   */
  @Prop({ type: Number, default: null, min: 0 })
  perKgFee!: number | null;

  /**
   * Percentage of order value expressed in basis points (1% = 100).
   * Populated when type = 'value_based'.
   * Applied as: Math.round(orderValueMinorUnits * percentOfValue / 10_000)
   */
  @Prop({ type: Number, default: null, min: 0 })
  percentOfValue!: number | null;
}

export const FeeRuleSchema = SchemaFactory.createForClass(FeeRule);

/**
 * DeliveryZone — a geographic grouping linked to a DeliveryMethod that
 * determines whether and at what cost the method is offered for a given
 * delivery address.
 *
 * Requirements: 6.2, 6.3, 6.7
 *
 * Key design points:
 * - `matchType` selects which address field is compared against `matchValues`.
 * - Zones are evaluated in ascending `sortOrder`; the first matching zone wins
 *   (DeliveryService.calculateFee — design.md Fee Calculation Algorithm).
 * - All monetary values are non-negative integers in minor currency units.
 * - No DELETE endpoint — HTTP 405 on any DELETE attempt (Requirement 6.7).
 */
@Schema({ timestamps: true, collection: "delivery_zones" })
export class DeliveryZone {
  @Prop({
    type: Types.ObjectId,
    ref: "DeliveryMethod",
    required: true,
    index: true,
  })
  deliveryMethodId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ type: String, required: true })
  name!: string;

  /**
   * Which address field is matched against `matchValues`:
   *   - `country_code`  → ISO 3166-1 alpha-2 code (e.g. "NG")
   *   - `region`        → State / province name (e.g. "Lagos")
   *   - `postal_prefix` → Leading digits of postal code (e.g. "10")
   */
  @Prop({ type: String, enum: ZONE_MATCH_TYPE_VALUES, required: true })
  matchType!: ZoneMatchType;

  /**
   * Values that trigger a match for this zone.
   * The service checks: matchValues.some(v => matchesAddress(matchType, v, address))
   */
  @Prop({ type: [String], default: [] })
  matchValues!: string[];

  @Prop({ type: FeeRuleSchema, required: true })
  feeRule!: FeeRule;

  /**
   * Lower values are evaluated first; ties are broken by insertion order.
   * Index on this field supports the ORDER BY sortOrder ASC query in
   * DeliveryService.calculateFee().
   */
  @Prop({ type: Number, default: 0, index: true })
  sortOrder!: number;

  createdAt!: Date;
  updatedAt!: Date;
}

export const DeliveryZoneSchema = SchemaFactory.createForClass(DeliveryZone);

// ─── Indexes ─────────────────────────────────────────────────────────────────
// deliveryMethodId, countryId, sortOrder single-field indexes are declared
// via `index: true` on the corresponding @Prop definitions above (Req 6.2).
//
// Compound index to accelerate zone lookups for a given method sorted by
// priority order — the primary query pattern in calculateFee().
DeliveryZoneSchema.index({ deliveryMethodId: 1, sortOrder: 1 });

// ─── No hard delete ───────────────────────────────────────────────────────────
// No DELETE endpoint is registered for this collection.  Any DELETE attempt on
// DeliveryController must return HTTP 405 (Requirement 6.7).
