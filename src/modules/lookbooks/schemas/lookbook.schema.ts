import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type LookbookDocument = Lookbook & Document;

export const LOOKBOOK_STATUS_VALUES = ["draft", "published", "archived"] as const;
export type LookbookStatus = (typeof LOOKBOOK_STATUS_VALUES)[number];

/**
 * Lookbook — a curated editorial collection of store products for a country.
 *
 * Staff create lookbooks in draft, publish them (setting publishedAt), and
 * archive when no longer active. Storefront reads only published lookbooks.
 */
@Schema({ timestamps: true, collection: "lookbooks" })
export class Lookbook {
  @Prop({ type: Types.ObjectId, ref: "Company", required: true, index: true })
  companyId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ required: true })
  title!: string;

  @Prop({ type: String, default: null })
  description!: string | null;

  /** Cloudinary public ID or full URL for the lookbook cover image. */
  @Prop({ type: String, default: null })
  coverImageUrl!: string | null;

  /**
   * Ordered list of StoreProduct ObjectIds that make up this lookbook.
   * Products may belong to any store within the country.
   */
  @Prop({ type: [Types.ObjectId], ref: "StoreProduct", default: [] })
  productIds!: Types.ObjectId[];

  @Prop({
    type: String,
    enum: LOOKBOOK_STATUS_VALUES,
    default: "draft",
    index: true,
  })
  status!: LookbookStatus;

  /** Set when status transitions to 'published'. */
  @Prop({ type: Date, default: null })
  publishedAt!: Date | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const LookbookSchema = SchemaFactory.createForClass(Lookbook);

LookbookSchema.index({ countryId: 1, status: 1 });
