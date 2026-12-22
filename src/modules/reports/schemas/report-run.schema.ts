import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type ReportRunDocument = ReportRun & Document;

export const REPORT_TYPE_VALUES = [
  "sales_summary",
  "order_list",
  "stock_value",
  "margin_analysis",
  "delivery_cost_vs_fee",
  "transfer_summary",
] as const;
export type ReportType = (typeof REPORT_TYPE_VALUES)[number];

export const REPORT_RUN_STATUS_VALUES = [
  "queued",
  "running",
  "complete",
  "failed",
] as const;
export type ReportRunStatus = (typeof REPORT_RUN_STATUS_VALUES)[number];

/** Requirements: 48.1, 56.1, 56.2 */
@Schema({ timestamps: true, collection: "report_runs" })
export class ReportRun {
  @Prop({ type: String, enum: REPORT_TYPE_VALUES, required: true })
  reportType!: ReportType;

  @Prop({
    type: String,
    enum: ["store", "country", "company"],
    required: true,
  })
  scopeType!: "store" | "country" | "company";

  @Prop({ type: Types.ObjectId, required: true })
  scopeId!: Types.ObjectId;

  @Prop({ type: Date, required: true })
  dateFrom!: Date;

  @Prop({ type: Date, required: true })
  dateTo!: Date;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  requestedBy!: Types.ObjectId;

  @Prop({
    type: String,
    enum: REPORT_RUN_STATUS_VALUES,
    default: "queued",
    index: true,
  })
  status!: ReportRunStatus;

  @Prop({ type: String, default: null })
  downloadUrl!: string | null;

  @Prop({ type: String, default: null })
  errorMessage!: string | null;

  @Prop({ type: Types.ObjectId, default: null, index: true })
  storeId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, default: null, index: true })
  countryId!: Types.ObjectId | null;
}

export const ReportRunSchema = SchemaFactory.createForClass(ReportRun);
