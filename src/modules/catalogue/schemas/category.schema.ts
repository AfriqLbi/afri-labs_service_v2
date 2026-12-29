import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type CategoryDocument = Category & Document;

export type CategorySubcategory = {
  id: string;
  name: string;
  slug: string;
};

/** Storefront category taxonomy used by the shop filter and product form. */
@Schema({ timestamps: true, collection: "categories" })
export class Category {
  @Prop({ required: true })
  name!: string;

  @Prop({ required: true, unique: true, lowercase: true })
  slug!: string;

  @Prop({ type: String, default: "" })
  blurb!: string;

  @Prop({ type: String, default: "" })
  imageUrl!: string;

  @Prop({
    type: String,
    enum: ["category", "section"],
    default: "category",
  })
  type!: "category" | "section";

  @Prop({ type: Number, default: 0 })
  sortOrder!: number;

  @Prop({ type: Types.ObjectId, default: null })
  parentId!: Types.ObjectId | null;

  @Prop({
    type: [
      {
        _id: false,
        id: { type: String },
        name: { type: String },
        slug: { type: String },
      },
    ],
    default: [],
  })
  subcategories!: CategorySubcategory[];

  createdAt!: Date;
  updatedAt!: Date;
}

export const CategorySchema = SchemaFactory.createForClass(Category);
