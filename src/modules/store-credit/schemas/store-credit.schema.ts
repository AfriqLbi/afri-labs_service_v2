import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type StoreCreditDocument = StoreCredit & Document;

@Schema({ _id: false })
export class StoreCreditTransaction {
  @Prop({ type: String, enum: ["credit", "debit"], required: true })
  type!: string;

  @Prop({ type: Number, required: true, min: 1 })
  amount!: number;

  @Prop({ type: String, required: true })
  reason!: string;

  @Prop({ type: Types.ObjectId, ref: "Order", default: null })
  orderId!: Types.ObjectId | null;

  @Prop({ type: Date, default: Date.now })
  createdAt!: Date;
}

export const StoreCreditTransactionSchema = SchemaFactory.createForClass(StoreCreditTransaction);

@Schema({ timestamps: true, collection: "storecredits" })
export class StoreCredit {
  @Prop({ type: Types.ObjectId, ref: "User", required: true, index: true })
  customerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ type: String, required: true })
  currency!: string;

  @Prop({ type: Number, required: true, min: 0, default: 0 })
  balance!: number;

  @Prop({ type: [StoreCreditTransactionSchema], default: [] })
  transactions!: StoreCreditTransaction[];
}

export const StoreCreditSchema = SchemaFactory.createForClass(StoreCredit);
StoreCreditSchema.index({ customerId: 1, storeId: 1, countryId: 1 }, { unique: true });
// No DELETE endpoint (Requirement 7.5)
