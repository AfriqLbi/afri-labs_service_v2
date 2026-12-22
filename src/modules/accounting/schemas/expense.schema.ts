import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type ExpenseDocument = Expense & Document;

export const EXPENSE_STATUS_VALUES = [
  "draft",
  "submitted",
  "approved",
  "rejected",
] as const;
export type ExpenseStatus = (typeof EXPENSE_STATUS_VALUES)[number];

/**
 * Expense schema – tracks store/country expenses with approval workflow.
 * Requirements: 49.1, 56.1, 56.2
 */
@Schema({ timestamps: true, collection: "expenses" })
export class Expense {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  countryId!: Types.ObjectId;

  /** Non-empty category string */
  @Prop({ type: String, required: true })
  category!: string;

  /** Positive integer in minor currency units */
  @Prop({ type: Number, required: true, min: 1 })
  amount!: number;

  /** ISO 4217 currency code */
  @Prop({ type: String, required: true })
  currency!: string;

  @Prop({ type: String, default: null })
  supplier!: string | null;

  @Prop({ type: String, default: null })
  receiptUrl!: string | null;

  @Prop({ type: String, default: null })
  description!: string | null;

  @Prop({
    type: String,
    enum: EXPENSE_STATUS_VALUES,
    default: "draft",
    index: true,
  })
  status!: ExpenseStatus;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  submittedBy!: Types.ObjectId;

  @Prop({ type: Date, default: null })
  submittedAt!: Date | null;

  @Prop({ type: Types.ObjectId, default: null })
  reviewedBy!: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  reviewedAt!: Date | null;

  @Prop({ type: String, default: null })
  rejectionReason!: string | null;
}

export const ExpenseSchema = SchemaFactory.createForClass(Expense);
