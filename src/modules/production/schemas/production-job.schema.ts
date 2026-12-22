import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type ProductionJobDocument = ProductionJob & Document;

// ─── Stage ────────────────────────────────────────────────────────────────────

export const STAGE_STATUS_VALUES = ["pending", "in_progress", "done"] as const;
export type StageStatus = (typeof STAGE_STATUS_VALUES)[number];

@Schema({ _id: true })
export class ProductionStage {
  @Prop({ type: String, required: true })
  name!: string;

  @Prop({
    type: String,
    enum: STAGE_STATUS_VALUES,
    default: "pending",
  })
  status!: StageStatus;

  @Prop({ type: Date, default: null })
  startedAt!: Date | null;

  @Prop({ type: Date, default: null })
  completedAt!: Date | null;
}

export const ProductionStageSchema =
  SchemaFactory.createForClass(ProductionStage);

// ─── Material ─────────────────────────────────────────────────────────────────

@Schema({ _id: true })
export class ProductionMaterial {
  @Prop({ type: String, required: true })
  name!: string;

  @Prop({ type: Number, required: true })
  qty!: number;

  @Prop({ type: String, required: true })
  unit!: string;

  @Prop({ type: String, default: null })
  notes!: string | null;
}

export const ProductionMaterialSchema =
  SchemaFactory.createForClass(ProductionMaterial);

// ─── QC status ────────────────────────────────────────────────────────────────

export const QC_STATUS_VALUES = [
  "pending",
  "passed",
  "failed",
  "rework",
] as const;
export type QcStatus = (typeof QC_STATUS_VALUES)[number];

// ─── Production-job status ────────────────────────────────────────────────────

export const PRODUCTION_JOB_STATUS_VALUES = [
  "created",
  "in_progress",
  "qc_pending",
  "completed",
  "cancelled",
] as const;
export type ProductionJobStatus =
  (typeof PRODUCTION_JOB_STATUS_VALUES)[number];

// ─── ProductionJob ────────────────────────────────────────────────────────────

/**
 * Tracks the end-to-end manufacturing lifecycle of a single order or custom
 * request (Requirements 5.1, 5.7).
 *
 * Monetary fields are intentionally absent; production jobs reference the
 * originating Order / CustomRequest for pricing.
 *
 * DELETE is not supported on this resource — HTTP 405 (design.md § Production).
 */
@Schema({ collection: "production_jobs", timestamps: true })
export class ProductionJob {
  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Order", required: true, index: true })
  orderId!: Types.ObjectId;

  /**
   * Present when the job originates from a custom-tailoring request;
   * null for standard catalogue orders.
   */
  @Prop({
    type: Types.ObjectId,
    ref: "CustomRequest",
    default: null,
    index: true,
  })
  customRequestId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: "User", default: null })
  assignedTailorId!: Types.ObjectId | null;

  @Prop({ type: Date, required: true })
  dueDate!: Date;

  @Prop({ type: [ProductionStageSchema], default: [] })
  stages!: ProductionStage[];

  @Prop({ type: [ProductionMaterialSchema], default: [] })
  materials!: ProductionMaterial[];

  @Prop({
    type: String,
    enum: QC_STATUS_VALUES,
    default: "pending",
  })
  qcStatus!: QcStatus;

  @Prop({ type: String, default: null })
  qcNotes!: string | null;

  @Prop({ type: Number, default: 0 })
  reworkCount!: number;

  @Prop({
    type: String,
    enum: PRODUCTION_JOB_STATUS_VALUES,
    default: "created",
    index: true,
  })
  status!: ProductionJobStatus;

  createdAt!: Date;
  updatedAt!: Date;
}

export const ProductionJobSchema = SchemaFactory.createForClass(ProductionJob);
