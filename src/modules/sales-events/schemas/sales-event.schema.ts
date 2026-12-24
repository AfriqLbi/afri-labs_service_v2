import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type SalesEventDocument = SalesEvent & Document;

export const SALES_EVENT_STATUS_VALUES = [
  "draft",
  "scheduled",
  "live",
  "ended",
  "cancelled",
] as const;

export const DISCOUNT_RULE_TYPE_VALUES = [
  "percent",
  "fixed",
  "special_price",
  "coupon",
  "free_delivery",
] as const;

export const APPLIES_TO_VALUES = ["all", "category", "variants"] as const;

@Schema({ _id: true })
export class DiscountRule {
  @Prop({ type: String, enum: DISCOUNT_RULE_TYPE_VALUES, required: true })
  type!: string;

  @Prop({ type: Number, required: true, min: 0 })
  value!: number;

  @Prop({ type: String, enum: APPLIES_TO_VALUES, default: "all" })
  appliesTo!: string;

  @Prop({ type: [String], default: [] })
  targetIds!: string[];

  @Prop({ type: String, default: null })
  couponCode!: string | null;

  @Prop({ type: Number, default: null })
  maxRedemptions!: number | null;

  @Prop({ type: Number, default: 1 })
  maxRedemptionsPerCustomer!: number;

  @Prop({ type: Number, default: 0 })
  redemptionCount!: number;

  @Prop({ type: Number, default: null })
  floorPrice!: number | null;

  @Prop({ type: Number, default: null })
  qtyCapPerOrder!: number | null;

  @Prop({ type: [Types.ObjectId], ref: "Variant", default: [] })
  excludedVariantIds!: Types.ObjectId[];
}

export const DiscountRuleSchema = SchemaFactory.createForClass(DiscountRule);

@Schema({ timestamps: true, collection: "salesevents" })
export class SalesEvent {
  @Prop({ type: Types.ObjectId, ref: "Company", required: true, index: true })
  companyId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", default: null, index: true })
  countryId!: Types.ObjectId | null;

  @Prop({ type: [Types.ObjectId], ref: "Store", default: [] })
  storeIds!: Types.ObjectId[];

  @Prop({ type: String, required: true })
  name!: string;

  @Prop({ type: String, default: null })
  description!: string | null;

  @Prop({ type: [DiscountRuleSchema], default: [] })
  discountRules!: DiscountRule[];

  @Prop({ type: Number, default: 1 })
  stackingCap!: number;

  @Prop({ type: Date, required: true })
  startAt!: Date;

  @Prop({ type: Date, required: true })
  endAt!: Date;

  @Prop({ type: String, required: true })
  timezone!: string;

  @Prop({
    type: String,
    enum: SALES_EVENT_STATUS_VALUES,
    default: "draft",
    index: true,
  })
  status!: string;
}

export const SalesEventSchema = SchemaFactory.createForClass(SalesEvent);
// companyId / countryId single-field indexes come from `index: true` on their
// @Prop declarations — declaring them again here made Mongoose warn about
// duplicate schema indexes on every boot.
SalesEventSchema.index({ status: 1, startAt: 1 });
SalesEventSchema.index({ status: 1, endAt: 1 });
// No DELETE endpoint (Requirement 5.7)
