import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type PaymentDocument = Payment & Document;

export const PAYMENT_STATUS_VALUES = [
  'initiated',
  'pending',
  'succeeded',
  'failed',
  'abandoned',
  'partially_refunded',
  'refunded',
  'disputed',
] as const;

export type PaymentStatus = (typeof PAYMENT_STATUS_VALUES)[number];

export const PAYMENT_PROVIDER_VALUES = [
  'paystack',
  'flutterwave',
  'stripe',
] as const;

/** Embedded refund sub-document. */
@Schema({ _id: false })
class RefundEntry {
  @Prop({ type: String, required: true })
  refundReference!: string;

  /** Amount in minor currency units (non-negative integer). */
  @Prop({ type: Number, required: true, min: 0 })
  amountMinorUnits!: number;

  @Prop({ type: String, required: true })
  status!: string;

  @Prop({ type: Date, required: true })
  refundedAt!: Date;
}

/**
 * Payment document.
 *
 * Monetary rule: `amountMinorUnits` and `refunds[].amountMinorUnits` are
 * stored as non-negative integers in minor currency units (e.g. kobo, cents).
 *
 * `webhookEvents` is append-only: only `$push` is allowed in production code.
 * No `$pull` or document replacement should ever be issued against this field.
 *
 * `idempotencyKey` is set to the gateway reference on creation so that
 * duplicate webhook deliveries are safely absorbed.
 *
 * Validates: Requirements 29.1, 29.2, 38.1, 38.2
 */
@Schema({ timestamps: true, collection: 'payments' })
export class Payment {
  @Prop({ type: Types.ObjectId, ref: 'Order', required: true, index: true })
  orderId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Store', required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Country', required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({
    type: String,
    enum: PAYMENT_PROVIDER_VALUES,
    required: true,
  })
  provider!: string;

  /** Gateway reference — unique across the payments collection. */
  @Prop({ type: String, required: true, unique: true })
  reference!: string;

  /** Total amount charged, in minor currency units. */
  @Prop({ type: Number, required: true, min: 0 })
  amountMinorUnits!: number;

  @Prop({ type: String, required: true })
  currency!: string;

  @Prop({
    type: String,
    enum: PAYMENT_STATUS_VALUES,
    default: 'initiated',
  })
  status!: PaymentStatus;

  /**
   * Idempotency key — unique index.
   * Typically set to the gateway reference on first insert so duplicate
   * webhook or reconcile calls for the same payment are safely idempotent.
   */
  @Prop({ type: String, required: true, unique: true })
  idempotencyKey!: string;

  /**
   * Append-only array of raw webhook event payloads received from the
   * gateway. Only `$push` is allowed; never `$pull` or replacement.
   */
  @Prop({ type: [MongooseSchema.Types.Mixed], default: [] })
  webhookEvents!: unknown[];

  @Prop({ type: [RefundEntry], default: [] })
  refunds!: RefundEntry[];
}

export const PaymentSchema = SchemaFactory.createForClass(Payment);

// Compound index for status-based queries ordered by creation time (Requirement 38.2)
PaymentSchema.index({ status: 1, createdAt: 1 });
