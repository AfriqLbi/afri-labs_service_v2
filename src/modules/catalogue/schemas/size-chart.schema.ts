import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type SizeChartDocument = SizeChart & Document;

/**
 * One allowed value for an attribute axis (e.g. size "M" or color "Blue").
 * `label` is what the storefront displays; `value` is what is stored in
 * Variant.attributes. `measurementMinCm`/`measurementMaxCm` describe the
 * body-measurement band that maps to this size, powering the size guide.
 */
@Schema({ _id: true })
export class SizeChartOption {
  /** Canonical stored value, e.g. "M". */
  @Prop({ type: String, required: true })
  value!: string;

  /** Display label, e.g. "Medium (M)". */
  @Prop({ type: String, required: true })
  label!: string;

  /** Sort order for storefront display. */
  @Prop({ type: Number, default: 0 })
  sortOrder!: number;

  /** Lower bound of the body measurement band, in cm. */
  @Prop({ type: Number, default: null })
  measurementMinCm!: number | null;

  /** Upper bound of the body measurement band, in cm. */
  @Prop({ type: Number, default: null })
  measurementMaxCm!: number | null;
}

export const SizeChartOptionSchema =
  SchemaFactory.createForClass(SizeChartOption);

/**
 * One attribute axis definition — e.g. `size`, `color`, `fabric`.
 * `key` must match the key used in Variant.attributes maps.
 */
@Schema({ _id: true })
export class SizeChartAttribute {
  /** Attribute key as used in Variant.attributes, e.g. "size". */
  @Prop({ type: String, required: true })
  key!: string;

  /** Display name, e.g. "Size". */
  @Prop({ type: String, required: true })
  label!: string;

  /** Allowed values for this attribute. */
  @Prop({ type: [SizeChartOptionSchema], default: [] })
  options!: SizeChartOption[];
}

export const SizeChartAttributeSchema =
  SchemaFactory.createForClass(SizeChartAttribute);

/**
 * SizeChart — per-country attribute schema for variants.
 *
 * A country's chart defines which attribute keys are allowed on variants and
 * which values each key may take. Variant create/update validates its
 * `attributes` map against the chart for the variant's country so that
 * "small", "Small" and "S" cannot coexist as different sizes.
 *
 * Sizing conventions differ per country (NG vs GH), hence country scoping.
 */
@Schema({ timestamps: true, collection: "size_charts" })
export class SizeChart {
  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  /** Optional category restriction, e.g. "women". null = applies to all. */
  @Prop({ type: String, default: null })
  category!: string | null;

  @Prop({ type: [SizeChartAttributeSchema], default: [] })
  attributes!: SizeChartAttribute[];

  @Prop({ type: Boolean, default: true })
  isActive!: boolean;

  createdAt!: Date;
  updatedAt!: Date;
}

export const SizeChartSchema = SchemaFactory.createForClass(SizeChart);

SizeChartSchema.index({ countryId: 1, category: 1 }, { unique: true });
