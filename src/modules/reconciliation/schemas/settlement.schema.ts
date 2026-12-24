import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type SettlementDocument = Settlement & Document;

export const SETTLEMENT_STATUS_VALUES = [
  "pending",
  "matched",
  "discrepancy",
  "resolved",
] as const;
export const SETTLEMENT_GATEWAY_VALUES = [
  "paystack",
  "flutterwave",
  "stripe",
] as const;

@Schema({ timestamps: true, collection: "settlements" })
export class Settlement {
  @Prop({ type: Types.ObjectId, ref: "Company", required: true, index: true })
  companyId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ type: String, enum: SETTLEMENT_GATEWAY_VALUES, required: true })
  gateway!: string;

  @Prop({ type: String, required: true })
  settlementPeriod!: string; // YYYY-MM-DD

  @Prop({ type: Number, required: true })
  reportedTotal!: number;

  @Prop({ type: Number, required: true })
  actualTotal!: number;

  @Prop({ type: Number, required: true })
  variance!: number; // reportedTotal - actualTotal

  @Prop({ type: String, required: true })
  currency!: string;

  @Prop({ type: Number, required: true })
  transactionCount!: number;

  @Prop({
    type: String,
    enum: SETTLEMENT_STATUS_VALUES,
    default: "pending",
    index: true,
  })
  status!: string;

  @Prop({ type: Types.ObjectId, ref: "User", default: null })
  resolvedBy!: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  resolvedAt!: Date | null;

  @Prop({ type: String, default: null })
  notes!: string | null;
}

export const SettlementSchema = SchemaFactory.createForClass(Settlement);
// companyId / countryId single-field indexes come from `index: true` on their
// @Prop declarations — declaring them again here made Mongoose warn about
// duplicate schema indexes on every boot.
SettlementSchema.index(
  { gateway: 1, settlementPeriod: 1, countryId: 1 },
  { unique: true },
);
// No DELETE endpoint (Requirement 9.5)
