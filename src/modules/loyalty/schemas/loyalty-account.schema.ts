import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type LoyaltyAccountDocument = LoyaltyAccount & Document;

export const LOYALTY_TIER_VALUES = [
  "bronze",
  "silver",
  "gold",
  "platinum",
] as const;
export type LoyaltyTier = (typeof LOYALTY_TIER_VALUES)[number];

export interface LoyaltyTransaction {
  type: "earn" | "redeem";
  points: number;
  description: string;
  referenceId: string;
  referenceType: string;
  createdAt: Date;
}

/** Requirement 45.1, 56.1, 56.2 */
@Schema({ timestamps: true, collection: "loyalty_accounts" })
export class LoyaltyAccount {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  customerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, default: null, index: true })
  storeId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, default: null, index: true })
  countryId!: Types.ObjectId | null;

  @Prop({ type: Number, default: 0, min: 0 })
  points!: number;

  @Prop({ type: String, enum: LOYALTY_TIER_VALUES, default: "bronze" })
  tier!: LoyaltyTier;

  @Prop({ type: Date, default: null })
  tierUpdatedAt!: Date | null;

  @Prop({
    type: [
      {
        type: { type: String, enum: ["earn", "redeem"], required: true },
        points: { type: Number, required: true },
        description: { type: String, default: "" },
        referenceId: { type: String, default: "" },
        referenceType: { type: String, default: "" },
        createdAt: { type: Date, default: Date.now },
      },
    ],
    default: [],
  })
  transactions!: LoyaltyTransaction[];
}

export const LoyaltyAccountSchema =
  SchemaFactory.createForClass(LoyaltyAccount);

LoyaltyAccountSchema.index(
  { customerId: 1, storeId: 1, countryId: 1 },
  { unique: true },
);
