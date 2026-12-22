import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type CountryDocument = Country & Document;

@Schema({ _id: false })
export class FeatureFlags {
  @Prop({ default: true })
  guestCheckoutEnabled!: boolean;

  @Prop({ default: true })
  posEnabled!: boolean;

  @Prop({ default: true })
  customRequestsEnabled!: boolean;

  @Prop({ default: true })
  giftsEnabled!: boolean;

  @Prop({ default: true })
  returnsEnabled!: boolean;

  @Prop({ default: true })
  salesEventsEnabled!: boolean;

  @Prop({ default: true })
  giftCardsEnabled!: boolean;

  @Prop({ default: true })
  groupOrdersEnabled!: boolean;

  @Prop({ default: true })
  storeCreditEnabled!: boolean;
}

export const FeatureFlagsSchema = SchemaFactory.createForClass(FeatureFlags);

@Schema({ timestamps: true, collection: "countries" })
export class Country {
  @Prop({ type: Types.ObjectId, ref: "Company", required: true, index: true })
  companyId!: Types.ObjectId;

  @Prop({ required: true })
  name!: string;

  @Prop({ required: true, uppercase: true, minlength: 2, maxlength: 2 })
  isoCode!: string;

  @Prop({ required: true })
  currency!: string;

  @Prop({ required: true })
  minorUnit!: number;

  @Prop({ required: true })
  timeZone!: string;

  @Prop({ required: true })
  language!: string;

  @Prop({ type: [String], default: [] })
  gatewayPriority!: string[];

  @Prop({ default: true })
  guestCheckoutEnabled!: boolean;

  @Prop({ required: true })
  returnWindowDays!: number;

  @Prop({ default: false })
  marketingConsentRequired!: boolean;

  @Prop({ type: FeatureFlagsSchema, default: () => ({}) })
  featureFlags!: FeatureFlags;

  @Prop({
    type: String,
    enum: ["active", "paused", "archived"],
    default: "active",
    index: true,
  })
  status!: string;
}

export const CountrySchema = SchemaFactory.createForClass(Country);
// Unique compound index: one isoCode per company
CountrySchema.index({ companyId: 1, isoCode: 1 }, { unique: true });

// Requirement 1.5: keep top-level guestCheckoutEnabled as the canonical source;
// mirror its value to featureFlags.guestCheckoutEnabled before every save.
CountrySchema.pre("save", function (next) {
  if (this.featureFlags == null) {
    this.featureFlags = {} as FeatureFlags;
  }
  this.featureFlags.guestCheckoutEnabled = this.guestCheckoutEnabled;
  next();
});
