import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type CouponDocument = Coupon & Document;

export const COUPON_DISCOUNT_TYPE_VALUES = [
  "percent",    // value = basis points (e.g. 1000 = 10%)
  "fixed",      // value in minor currency units
  "free_delivery",
] as const;

export type CouponDiscountType = (typeof COUPON_DISCOUNT_TYPE_VALUES)[number];

/**
 * Coupon — a redeemable discount code scoped to a company and optionally
 * a country or store.
 *
 * Usage is tracked via `usedCount`. Once `usedCount >= maxUses` the coupon
 * is exhausted and returns COUPON_EXHAUSTED. Expired coupons (expiresAt in
 * the past) return COUPON_INVALID.
 *
 * No DELETE endpoint — set `isActive = false` to deactivate.
 */
@Schema({ timestamps: true, collection: "coupons" })
export class Coupon {
  @Prop({ type: Types.ObjectId, ref: "Company", required: true, index: true })
  companyId!: Types.ObjectId;

  /** Optional country restriction. null = valid in all countries. */
  @Prop({ type: Types.ObjectId, ref: "Country", default: null, index: true })
  countryId!: Types.ObjectId | null;

  /** Optional store restriction. null = valid in all stores. */
  @Prop({ type: Types.ObjectId, ref: "Store", default: null })
  storeId!: Types.ObjectId | null;

  /** Uppercase coupon code, e.g. "SAVE10". */
  @Prop({ required: true, uppercase: true, index: true })
  code!: string;

  @Prop({
    type: String,
    enum: COUPON_DISCOUNT_TYPE_VALUES,
    required: true,
  })
  discountType!: CouponDiscountType;

  /**
   * Discount value:
   *   - percent: basis points (1000 = 10%)
   *   - fixed: minor currency units (e.g. 50000 = ₦500)
   *   - free_delivery: ignored (set to 0)
   */
  @Prop({ type: Number, required: true, min: 0 })
  value!: number;

  /** Minimum order subtotal (minor units) for the coupon to apply. */
  @Prop({ type: Number, default: 0 })
  minimumOrderValue!: number;

  /** Max total redemptions across all customers. null = unlimited. */
  @Prop({ type: Number, default: null })
  maxUses!: number | null;

  /** Max uses per customer. null = unlimited. */
  @Prop({ type: Number, default: 1 })
  maxUsesPerCustomer!: number | null;

  /** Current total redemption count. Incremented atomically at checkout. */
  @Prop({ type: Number, default: 0 })
  usedCount!: number;

  /** Coupon validity window start. null = active immediately. */
  @Prop({ type: Date, default: null })
  startsAt!: Date | null;

  /** Coupon validity window end. null = never expires. */
  @Prop({ type: Date, default: null })
  expiresAt!: Date | null;

  @Prop({ type: Boolean, default: true, index: true })
  isActive!: boolean;

  createdAt!: Date;
  updatedAt!: Date;
}

export const CouponSchema = SchemaFactory.createForClass(Coupon);

// One code per company (codes must be globally unique within a company)
CouponSchema.index({ companyId: 1, code: 1 }, { unique: true });
