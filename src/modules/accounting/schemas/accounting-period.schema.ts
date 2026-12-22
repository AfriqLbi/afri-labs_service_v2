import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type AccountingPeriodDocument = AccountingPeriod & Document;

/**
 * AccountingPeriod schema – tracks open/closed states for financial periods.
 * Requirements: 50.1, 56.1, 56.2
 */
@Schema({ timestamps: true, collection: "accounting_periods" })
export class AccountingPeriod {
  /** Period in 'YYYY-MM' format */
  @Prop({ type: String, required: true })
  period!: string;

  @Prop({ type: Types.ObjectId, default: null, index: true })
  storeId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, default: null, index: true })
  countryId!: Types.ObjectId | null;

  @Prop({
    type: String,
    enum: ["open", "closed"],
    default: "open",
    index: true,
  })
  status!: "open" | "closed";

  @Prop({ type: Types.ObjectId, default: null })
  closedBy!: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  closedAt!: Date | null;
}

export const AccountingPeriodSchema =
  SchemaFactory.createForClass(AccountingPeriod);

// Unique compound index: { period, storeId, countryId }
AccountingPeriodSchema.index(
  { period: 1, storeId: 1, countryId: 1 },
  { unique: true },
);
