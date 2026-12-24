import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Schema as MongooseSchema, Types } from "mongoose";

export type MeasurementProfileDocument = MeasurementProfile & Document;

/** One stored measurement entry: key + label + value in cm. */
@Schema({ _id: false })
export class StoredMeasurementField {
  @Prop({ type: String, required: true })
  key!: string;

  @Prop({ type: String, required: true })
  label!: string;

  @Prop({ type: Number, required: true, min: 1, max: 400 })
  value!: number;
}

export const StoredMeasurementFieldSchema = SchemaFactory.createForClass(
  StoredMeasurementField,
);

/**
 * MeasurementProfile — reusable body measurements per customer per country.
 *
 * Storefront shape compatibility: `fields[]` stores the exact
 * { key, label, value } entries the frontend sends, so reads round-trip
 * without translation. `measurements` keeps the derived key→number map for
 * internal consumers (custom-request prefill) that expect the map form.
 *
 * `garmentType` / `garmentLabel` mirror the storefront's profile naming —
 * a customer can hold one profile per garment type per country.
 */
@Schema({ timestamps: true, collection: "measurement_profiles" })
export class MeasurementProfile {
  @Prop({ type: Types.ObjectId, ref: "User", required: true, index: true })
  customerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  /** Garment type discriminator, e.g. dress, suit, trousers. */
  @Prop({ type: String, default: null })
  garmentType!: string | null;

  /** Optional display label, e.g. "My Wedding Gown Profile". */
  @Prop({ type: String, default: null })
  garmentLabel!: string | null;

  /** Stored fields exactly as the storefront submits them. */
  @Prop({ type: [StoredMeasurementFieldSchema], default: [] })
  fields!: StoredMeasurementField[];

  /** Derived key → value (cm) map for internal consumers. */
  @Prop({ type: MongooseSchema.Types.Map, of: Number, default: {} })
  measurements!: Map<string, number>;

  @Prop({ type: String, default: null })
  notes!: string | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const MeasurementProfileSchema =
  SchemaFactory.createForClass(MeasurementProfile);

// One profile per (customer, country, garment type) — allows a customer to
// hold distinct profiles (dress vs trousers) within one country.
MeasurementProfileSchema.index(
  { customerId: 1, countryId: 1, garmentType: 1 },
  { unique: true },
);
