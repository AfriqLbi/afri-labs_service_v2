import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document } from "mongoose";

export type AuditLogDocument = AuditLog & Document;

export type AuditAction =
  | "price_changed"
  | "stock_movement_created"
  | "role_assigned"
  | "refund_issued"
  | "settings_changed"
  | "order_status_changed"
  | "payment_webhook_received"
  // Phase 2 actions (design.md § Cross-cutting audit additions, Task 18.1)
  | "custom_request_submitted"
  | "quote_sent"
  | "quote_accepted"
  | "pos_order_created"
  | "support_ticket_created"
  | "production_job_created"
  | "return_request_submitted"
  | "shipment_created"
  | "shipment_delivered"
  | "return_resolved";

@Schema({ timestamps: false, collection: "audit_logs" })
export class AuditLog {
  @Prop({ required: true, index: true })
  entity!: string;

  @Prop({ required: true, index: true })
  entityId!: string;

  @Prop({ required: true })
  action!: string;

  @Prop({ required: true, index: true })
  actorId!: string;

  @Prop({ default: null, index: true })
  storeId!: string | null;

  @Prop({ default: null, index: true })
  countryId!: string | null;

  @Prop({ type: Object, default: null })
  before!: Record<string, unknown> | null;

  @Prop({ type: Object, default: null })
  after!: Record<string, unknown> | null;

  @Prop({ default: null })
  ip!: string | null;

  @Prop({ default: null })
  userAgent!: string | null;

  @Prop({ required: true, index: true, default: () => new Date() })
  timestamp!: Date;
}

export const AuditLogSchema = SchemaFactory.createForClass(AuditLog);
