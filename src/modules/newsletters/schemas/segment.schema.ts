import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Schema as MongooseSchema, Types } from "mongoose";

export type SegmentDocument = Segment & Document;

export interface FilterRule {
  field: string;
  operator: string;
  value: unknown;
}

/** Requirements: 43.1, 56.1 */
@Schema({ timestamps: true, collection: "segments" })
export class Segment {
  @Prop({ type: String, required: true })
  name!: string;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  companyId!: Types.ObjectId;

  @Prop({ type: String, default: null })
  description!: string | null;

  @Prop({
    type: [
      {
        field: { type: String, required: true },
        operator: { type: String, required: true },
        value: { type: MongooseSchema.Types.Mixed, required: true },
      },
    ],
    default: [],
  })
  filters!: FilterRule[];

  @Prop({ type: Types.ObjectId, required: true })
  createdBy!: Types.ObjectId;
}

export const SegmentSchema = SchemaFactory.createForClass(Segment);
