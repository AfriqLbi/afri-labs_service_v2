import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type NewsletterCampaignDocument = NewsletterCampaign & Document;

export const CAMPAIGN_STATUS_VALUES = [
  "draft",
  "scheduled",
  "sending",
  "sent",
  "cancelled",
] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUS_VALUES)[number];

/** Requirements: 42.1, 56.1, 56.2 */
@Schema({ timestamps: true, collection: "newsletter_campaigns" })
export class NewsletterCampaign {
  @Prop({ type: String, required: true })
  name!: string;

  @Prop({ type: String, required: true })
  subject!: string;

  @Prop({ type: String, required: true })
  htmlBody!: string;

  @Prop({ type: String, required: true })
  templateType!: string;

  @Prop({ type: Types.ObjectId, default: null })
  segmentId!: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  scheduledAt!: Date | null;

  @Prop({ type: String, enum: CAMPAIGN_STATUS_VALUES, default: "draft" })
  status!: CampaignStatus;

  @Prop({ type: Date, default: null })
  sentAt!: Date | null;

  @Prop({ type: Number, default: null })
  recipientCount!: number | null;

  @Prop({ type: Types.ObjectId, default: null, index: true })
  storeId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, default: null, index: true })
  countryId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  companyId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true })
  createdBy!: Types.ObjectId;

  @Prop({ type: String, default: null })
  scheduledJobId!: string | null;
}

export const NewsletterCampaignSchema =
  SchemaFactory.createForClass(NewsletterCampaign);

NewsletterCampaignSchema.index({ status: 1 });
