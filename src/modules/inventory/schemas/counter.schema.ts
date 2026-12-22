import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type CounterDocument = Counter & Document;

/**
 * Counter — atomic per-store daily sequence used for orderNumber generation
 * (`{STORE_CODE}-{YYYYMMDD}-{SEQ}`) via findOneAndUpdate({ $inc: { seq: 1 } },
 * { upsert: true }) (Requirement 24.2).
 */
@Schema({ timestamps: false, collection: "counters" })
export class Counter {
  @Prop({ type: Types.ObjectId, ref: "Store", required: true })
  storeId!: Types.ObjectId;

  /** Calendar day the counter belongs to, formatted YYYYMMDD. */
  @Prop({ type: String, required: true })
  date!: string;

  @Prop({ type: Number, default: 0 })
  seq!: number;
}

export const CounterSchema = SchemaFactory.createForClass(Counter);

// Exactly one counter per (storeId, date) — database-enforced
CounterSchema.index({ storeId: 1, date: 1 }, { unique: true });
