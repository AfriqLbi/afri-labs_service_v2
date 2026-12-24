import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type CouponUsageDocument = CouponUsage & Document;

/**
 * CouponUsage — per-customer redemption record.
 * Used to enforce maxUsesPerCustomer limits.
 */
@Schema({ timestamps: true, collection: "coupon_usages" })
export class CouponUsage {
  @Prop({ type: Types.ObjectId, ref: "Coupon", required: true, index: true })
  couponId!: Types.ObjectId;

  /** null for guest redemptions (tracked by guestEmail instead). */
  @Prop({ type: Types.ObjectId, ref: "User", default: null, index: true })
  customerId!: Types.ObjectId | null;

  @Prop({ type: String, default: null })
  guestEmail!: string | null;

  @Prop({ type: Types.ObjectId, ref: "Order", required: true })
  orderId!: Types.ObjectId;

  createdAt!: Date;
  updatedAt!: Date;
}

export const CouponUsageSchema = SchemaFactory.createForClass(CouponUsage);
