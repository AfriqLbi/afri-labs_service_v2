import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type StoreDocument = Store & Document;

const AddressSchema = {
  line1: String,
  line2: String,
  city: String,
  state: String,
  country: String,
  postalCode: String,
  lat: Number,
  lng: Number,
};

@Schema({ timestamps: true, collection: "stores" })
export class Store {
  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Company", required: true, index: true })
  companyId!: Types.ObjectId;

  @Prop({ required: true })
  name!: string;

  @Prop({ required: true, uppercase: true })
  code!: string;

  @Prop({
    type: String,
    enum: ["physical", "online", "warehouse", "pickup_point"],
    required: true,
  })
  type!: string;

  @Prop({ type: AddressSchema, default: {} })
  address!: Record<string, unknown>;

  @Prop({ type: Object, default: {} })
  settings!: Record<string, unknown>;

  @Prop({ default: false })
  fulfillsFromPhysical!: boolean;

  /** Contact email for order notifications sent to store staff. */
  @Prop({ type: String, default: null })
  notificationEmail!: string | null;

  /** Store phone number. */
  @Prop({ type: String, default: null })
  phone!: string | null;

  @Prop({
    type: String,
    enum: ["active", "paused", "archived"],
    default: "active",
    index: true,
  })
  status!: string;
}

export const StoreSchema = SchemaFactory.createForClass(Store);
StoreSchema.index({ countryId: 1, code: 1 }, { unique: true });
