import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type ReferralCodeDocument = ReferralCode & Document;

/** Requirement 46.1, 56.1, 56.2 */
@Schema({ timestamps: true, collection: "referral_codes" })
export class ReferralCode {
  @Prop({ type: String, required: true, unique: true, uppercase: true })
  code!: string;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, default: null, index: true })
  storeId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, default: null, index: true })
  countryId!: Types.ObjectId | null;

  @Prop({ type: Number, default: 0, min: 0 })
  usageCount!: number;

  @Prop({ type: Number, default: null })
  maxUsage!: number | null;

  @Prop({ type: Boolean, default: true })
  isActive!: boolean;
}

export const ReferralCodeSchema = SchemaFactory.createForClass(ReferralCode);
