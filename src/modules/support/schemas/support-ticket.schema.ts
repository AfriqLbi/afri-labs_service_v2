import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type SupportTicketDocument = SupportTicket & Document;

export const SUPPORT_TICKET_CHANNEL_VALUES = [
  "email",
  "whatsapp",
  "web",
] as const;

export type SupportTicketChannel =
  (typeof SUPPORT_TICKET_CHANNEL_VALUES)[number];

export const SUPPORT_TICKET_STATUS_VALUES = [
  "open",
  "in_progress",
  "resolved",
  "closed",
] as const;

export type SupportTicketStatus =
  (typeof SUPPORT_TICKET_STATUS_VALUES)[number];

/**
 * SupportTicket — customer-service case linked to a customer and optionally
 * to an Order (Requirements 11.1, 11.7).
 *
 * `closed` is terminal: once set, no further status mutation is permitted —
 * service-level guard rejects with HTTP 422 TICKET_ALREADY_CLOSED
 * (Requirement 11.5 / Property 12).
 *
 * No DELETE endpoint is registered for this collection — HTTP 405 on any
 * DELETE attempt (Requirement 11.7).
 */
@Schema({ timestamps: true, collection: "support_tickets" })
export class SupportTicket {
  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "User", default: null, index: true })
  customerId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: "Order", default: null, index: true })
  orderId!: Types.ObjectId | null;

  @Prop({ type: String, required: true, maxlength: 200 })
  subject!: string;

  @Prop({ type: String, required: true })
  description!: string;

  @Prop({
    type: String,
    enum: SUPPORT_TICKET_CHANNEL_VALUES,
    required: true,
  })
  channel!: SupportTicketChannel;

  @Prop({
    type: String,
    enum: SUPPORT_TICKET_STATUS_VALUES,
    default: "open",
    index: true,
  })
  status!: SupportTicketStatus;

  @Prop({ type: Types.ObjectId, ref: "User", default: null })
  assignedStaffId!: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  resolvedAt!: Date | null;

  @Prop({ type: Date, default: null })
  closedAt!: Date | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const SupportTicketSchema =
  SchemaFactory.createForClass(SupportTicket);

// Store-scoped status queries (Requirement 11.1 index policy).
SupportTicketSchema.index({ storeId: 1, status: 1 });

// ─── Closed-state finality ───────────────────────────────────────────────────
// Once status = 'closed', no status mutation is permitted. Enforced by
// SupportService.updateStatus() with HTTP 422 TICKET_ALREADY_CLOSED
// (Requirement 11.5 / Property 12).

// ─── No hard delete ──────────────────────────────────────────────────────────
// No DELETE endpoint is registered for this collection. Any DELETE attempt
// on SupportController must return HTTP 405 (Requirement 11.7).
