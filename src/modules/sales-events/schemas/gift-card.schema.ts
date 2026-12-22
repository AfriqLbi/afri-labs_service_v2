import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type GiftCardDocument = GiftCard & Document;

export const GIFT_CARD_STATUS_VALUES = ["active", "redeemed", "expired", "voided"] as const;

@Schema({ timestamps: true, collection: "giftcards" })
export class GiftCard {
  @Prop({ type: String, required: true, uppercase: true, minlength: 8 })
  code!: string;

  @Prop({ type: Types.ObjectId, ref: "Company", required: true, index: true })
  companyId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Store", default: null, index: true })
  storeId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: "Country", default: null, index: true })
  countryId!: Types.ObjectId | null;

  @Prop({ type: String, required: true })
  currency!: string;

  @Prop({ type: Number, required: true, min: 1 })
  initialValue!: number;

  @Prop({ type: Number, required: true, min: 0 })
  balance!: number;

  @Prop({ type: Date, default: null })
  expiresAt!: Date | null;

  @Prop({ type: Types.ObjectId, ref: "User", default: null })
  issuedToCustomerId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: "Order", default: null })
  purchasedViaOrderId!: Types.ObjectId | null;

  @Prop({
    type: String,
    enum: GIFT_CARD_STATUS_VALUES,
    default: "active",
    index: true,
  })
  status!: string;
}

export const GiftCardSchema = SchemaFactory.createForClass(GiftCard);
GiftCardSchema.index({ code: 1 }, { unique: true });
GiftCardSchema.index({ status: 1, expiresAt: 1 });
// No DELETE endpoint (Requirement 6.5)
