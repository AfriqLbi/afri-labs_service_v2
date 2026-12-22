import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type EarnRuleDocument = EarnRule & Document;

export const EARN_TRIGGER_VALUES = [
  "order_placed",
  "referral_completed",
] as const;
export type EarnTrigger = (typeof EARN_TRIGGER_VALUES)[number];

/** Requirement 45.3, 56.1 */
@Schema({ timestamps: true, collection: "earn_rules" })
export class EarnRule {
  @Prop({ type: Types.ObjectId, default: null, index: true })
  storeId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, default: null, index: true })
  countryId!: Types.ObjectId | null;

  @Prop({
    type: String,
    enum: EARN_TRIGGER_VALUES,
    required: true,
    index: true,
  })
  triggerEvent!: EarnTrigger;

  @Prop({ type: Number, default: null })
  pointsPerMinorUnit!: number | null;

  @Prop({ type: Number, default: null, min: 0 })
  fixedPoints!: number | null;

  @Prop({ type: Boolean, default: true })
  isActive!: boolean;
}

export const EarnRuleSchema = SchemaFactory.createForClass(EarnRule);
