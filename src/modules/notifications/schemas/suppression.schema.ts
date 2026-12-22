import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document } from "mongoose";

export type SuppressionDocument = Suppression & Document;

export const SUPPRESSION_REASON_VALUES = [
  "bounce",
  "complaint",
  "unsubscribe",
] as const;

export type SuppressionReason = (typeof SUPPRESSION_REASON_VALUES)[number];

/**
 * Suppression — permanent email suppression record (Requirement 36.7).
 *
 * A suppressed address is never sent any email (transactional or marketing)
 * until manually removed by an admin. The SendEmailProcessor checks this
 * collection before every Resend API call.
 *
 * Suppression entries are created in two ways:
 *   1. Automatically: when Resend delivers a 'bounced' or 'complained'
 *      webhook event (Property 35).
 *   2. Manually: when a user unsubscribes via a one-click link, which also
 *      sets ConsentRecord.revokedAt but writes a Suppression entry with
 *      reason 'unsubscribe' (Requirement 36.5).
 *
 * The `email` field carries a unique index — a given address can only appear
 * once. The unique index is set at the database level (Requirement 36.7).
 *
 * Validates: Requirement 36.7
 */
@Schema({ timestamps: false, collection: "suppressions" })
export class Suppression {
  /** Email address being suppressed — unique index (Requirement 36.7). */
  @Prop({
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
  })
  email!: string;

  /**
   * Why this address was suppressed.
   *
   * - `bounce`      — Resend reported a hard bounce
   * - `complaint`   — recipient marked as spam
   * - `unsubscribe` — user clicked unsubscribe link (Requirement 36.5)
   */
  @Prop({
    type: String,
    enum: SUPPRESSION_REASON_VALUES,
    required: true,
  })
  reason!: SuppressionReason;

  @Prop({ type: Date, required: true, default: Date.now })
  suppressedAt!: Date;
}

export const SuppressionSchema = SchemaFactory.createForClass(Suppression);
// unique(email) is declared via unique: true on the @Prop definition above.
