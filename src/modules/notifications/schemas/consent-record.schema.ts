import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type ConsentRecordDocument = ConsentRecord & Document;

export const CONSENT_SOURCE_VALUES = [
  "registration",
  "checkout",
  "preference_centre",
] as const;

export type ConsentSource = (typeof CONSENT_SOURCE_VALUES)[number];

/**
 * ConsentRecord — marketing consent ledger entry.
 *
 * A record is keyed by either `userId` (authenticated customers) or
 * `guestEmail` (guest checkout). `marketingConsent = true` with
 * `revokedAt = null` represents active consent; anything else means the
 * SendEmailProcessor must skip marketing sends (Requirement 36.4 /
 * Property 36).
 *
 * Validates: Requirement 36.3
 */
@Schema({ timestamps: true, collection: "consent_records" })
export class ConsentRecord {
  @Prop({ type: Types.ObjectId, ref: "User", default: null, index: true })
  userId!: Types.ObjectId | null;

  @Prop({ type: String, default: null, lowercase: true, index: true })
  guestEmail!: string | null;

  @Prop({ type: Boolean, default: false })
  marketingConsent!: boolean;

  @Prop({
    type: String,
    enum: CONSENT_SOURCE_VALUES,
    required: true,
  })
  source!: ConsentSource;

  @Prop({ type: Date, required: true })
  consentedAt!: Date;

  /** Non-null marks consent as revoked. */
  @Prop({ type: Date, default: null })
  revokedAt!: Date | null;
}

export const ConsentRecordSchema =
  SchemaFactory.createForClass(ConsentRecord);

// userId / guestEmail single-field indexes are declared via `index: true` on
// the corresponding @Prop definitions above.
