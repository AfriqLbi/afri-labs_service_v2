import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document } from "mongoose";

export type NotificationTemplateDocument = NotificationTemplate & Document;

/**
 * Canonical notification template type values.
 *
 * Full list from design.md § NotificationTemplate (design.md governs; the
 * Phase 1 seed task only populates the seven Phase 1 transactional
 * templates, but the enum covers every type the schema may hold).
 */
export const NOTIFICATION_TEMPLATE_TYPE_VALUES = [
  "order_placed",
  "order_paid",
  "order_shipped",
  "order_delivered",
  "payment_failed",
  "refund_issued",
  "quote_sent",
  "guest_tracking",
  "low_stock_alert",
  "staff_digest",
  // Phase 2 template types (Requirements 12.1–12.9, Task 17.1)
  "quote_accepted",
  "production_started",
  "shipment_created",
  "shipment_delivered",
  "return_requested",
  "return_resolved",
  // Phase 4 template types (Requirements 53.1)
  "newsletter_campaign",
  "referral_joined",
  "loyalty_tier_upgrade",
  "expense_approved",
  "report_ready",
] as const;

export type NotificationTemplateType =
  (typeof NOTIFICATION_TEMPLATE_TYPE_VALUES)[number];

/**
 * NotificationTemplate — Handlebars email template stored in MongoDB.
 *
 * `subject`, `htmlBody`, and `textBody` are Handlebars sources compiled at
 * send time by the SendEmailProcessor (task 26.4). One template per
 * `(type, locale)` pair — database-enforced by the unique compound index.
 *
 * Validates: Requirements 34.1, 34.2
 */
@Schema({ timestamps: true, collection: "notification_templates" })
export class NotificationTemplate {
  @Prop({
    type: String,
    enum: NOTIFICATION_TEMPLATE_TYPE_VALUES,
    required: true,
  })
  type!: NotificationTemplateType;

  /** Locale tag (e.g. 'en'). */
  @Prop({ type: String, required: true, lowercase: true })
  locale!: string;

  @Prop({ type: String, required: true })
  subject!: string;

  /** Handlebars HTML body source. */
  @Prop({ type: String, required: true })
  htmlBody!: string;

  /** Handlebars plain-text body source. */
  @Prop({ type: String, required: true })
  textBody!: string;
}

export const NotificationTemplateSchema =
  SchemaFactory.createForClass(NotificationTemplate);

// One template per (type, locale) — database-enforced (Requirement 34.1)
NotificationTemplateSchema.index({ type: 1, locale: 1 }, { unique: true });
