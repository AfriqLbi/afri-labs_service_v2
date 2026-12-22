import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document } from "mongoose";

export type IdempotencyRecordDocument = IdempotencyRecord & Document;

@Schema({ timestamps: false, collection: "idempotency_records" })
export class IdempotencyRecord {
  @Prop({ required: true, unique: true, index: true })
  key!: string;

  @Prop({ required: true })
  statusCode!: number;

  @Prop({ required: true })
  bodyHash!: string;

  @Prop({ type: Object, required: true })
  body!: Record<string, unknown>;

  @Prop({ required: true })
  expiresAt!: Date;

  @Prop({ default: () => new Date() })
  createdAt!: Date;
}

export const IdempotencyRecordSchema =
  SchemaFactory.createForClass(IdempotencyRecord);

// TTL index — MongoDB auto-deletes documents after expiresAt passes
IdempotencyRecordSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
