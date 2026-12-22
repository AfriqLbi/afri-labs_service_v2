import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type MessageLogDocument = MessageLog & Document;

export const MESSAGE_LOG_STATUS_VALUES = [
  "queued",
  "sent",
  "delivered",
  "bounced",
  "complained",
  "failed",
] as const;

export type MessageLogStatus = (typeof MESSAGE_LOG_STATUS_VALUES)[number];

/**
 * MessageLog — append-only record of every email dispatch attempt.
 *
 * timestamps: false because this collection is append-only; there is
 * intentionally no updatedAt path. createdAt is set explicitly on insert
 * and never mutated afterwards (same pattern as StockMovement).
 *
 * `idempotencyKey` carries a unique index so the SendEmailProcessor can
 * detect duplicate deliveries of the same notification job without sending
 * twice (Requirement 35.2 / Property 34). Resend webhook events update
 * status only in Phase 1 follow-up tasks (27.x).
 *
 * Validates: Requirements 35.3, 38.1, 38.2
 */
@Schema({ timestamps: false, collection: "message_logs" })
export class MessageLog {
  /** BullMQ job id of the originating SendEmailJob. */
  @Prop({ type: String, required: true })
  notificationJobId!: string;

  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ type: String, required: true, lowercase: true, index: true })
  recipientEmail!: string;

  @Prop({ type: String, required: true })
  templateType!: string;

  /** Resend-assigned message identifier, populated after the API call. */
  @Prop({ type: String, default: null })
  resendMessageId!: string | null;

  @Prop({
    type: String,
    enum: MESSAGE_LOG_STATUS_VALUES,
    default: "queued",
  })
  status!: MessageLogStatus;

  /** Unique — duplicate dispatch of the same notification job is a no-op. */
  @Prop({ type: String, required: true, unique: true })
  idempotencyKey!: string;

  @Prop({ type: Date, default: null })
  sentAt!: Date | null;

  @Prop({ type: Date, default: null })
  deliveredAt!: Date | null;

  @Prop({ type: Date, default: Date.now })
  createdAt!: Date;
}

export const MessageLogSchema = SchemaFactory.createForClass(MessageLog);

// ─── Intentionally no update/delete endpoints ────────────────────────────────
// The collection is append-only by design (Requirement 35.3).
// storeId / countryId / recipientEmail single-field indexes are declared via
// `index: true` on the corresponding @Prop definitions above (Req 38.1, 38.2).
