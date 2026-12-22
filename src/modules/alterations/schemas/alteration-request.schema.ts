import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type AlterationRequestDocument = AlterationRequest & Document;

export const ALTERATION_STATUS_VALUES = [
  "requested", "under_review", "in_progress", "completed", "rejected",
] as const;

@Schema({ timestamps: true, collection: "alterationrequests" })
export class AlterationRequest {
  @Prop({ type: Types.ObjectId, ref: "Order", required: true, index: true })
  orderId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "ProductionJob", default: null, index: true })
  productionJobId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "User", required: true, index: true })
  customerId!: Types.ObjectId;

  @Prop({ type: String, required: true })
  lineRef!: string;

  @Prop({ type: String, required: true })
  description!: string;

  @Prop({ type: Map, of: Number, default: null })
  measurements!: Map<string, number> | null;

  @Prop({ type: [String], default: [] })
  referenceImageUrls!: string[];

  @Prop({ type: Date, required: true })
  warrantyExpiresAt!: Date;

  @Prop({
    type: String,
    enum: ALTERATION_STATUS_VALUES,
    default: "requested",
    index: true,
  })
  status!: string;

  @Prop({ type: Types.ObjectId, ref: "User", default: null })
  assignedStaffId!: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  resolvedAt!: Date | null;

  @Prop({ type: String, default: null })
  notes!: string | null;
}

export const AlterationRequestSchema = SchemaFactory.createForClass(AlterationRequest);
// No DELETE endpoint (Requirement 10.5)
