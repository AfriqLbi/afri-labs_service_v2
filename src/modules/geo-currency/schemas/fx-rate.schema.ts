import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document } from "mongoose";

export type FxRateDocument = FxRate & Document;

/** Rate convention: 1 NGN = rate units of `currency`. */
@Schema({ timestamps: true, collection: "fx_rates" })
export class FxRate {
  @Prop({ required: true, unique: true, uppercase: true })
  currency!: string;

  /** 1 NGN = rate units of this currency. NGN is always 1. */
  @Prop({ required: true, min: 0 })
  rate!: number;

  @Prop({ type: Date, required: true })
  refreshedAt!: Date;

  @Prop({ type: String, default: "fallback" })
  source!: string;
}

export const FxRateSchema = SchemaFactory.createForClass(FxRate);
