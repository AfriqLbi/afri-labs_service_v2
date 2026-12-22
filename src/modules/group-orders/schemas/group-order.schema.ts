import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type GroupOrderDocument = GroupOrder & Document;

export const GROUP_ORDER_STATUS_VALUES = ["open", "closed", "confirmed", "cancelled"] as const;
export const GROUP_ORDER_PAY_MODE_VALUES = ["individual", "collective"] as const;

@Schema({ _id: true })
export class GroupOrderMember {
  @Prop({ type: Types.ObjectId, ref: "User", default: null })
  userId!: Types.ObjectId | null;

  @Prop({ type: String, default: null })
  guestEmail!: string | null;

  @Prop({ type: String, required: true })
  name!: string;

  @Prop({ type: String, default: null })
  individualSpec!: string | null;

  @Prop({ type: Types.ObjectId, ref: "Order", default: null })
  orderId!: Types.ObjectId | null;

  @Prop({ type: String, enum: ["pending", "submitted", "cancelled"], default: "pending" })
  status!: string;
}

export const GroupOrderMemberSchema = SchemaFactory.createForClass(GroupOrderMember);

@Schema({ timestamps: true, collection: "grouporders" })
export class GroupOrder {
  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ type: String, required: true })
  name!: string;

  @Prop({ type: Date, default: null })
  eventDate!: Date | null;

  @Prop({ type: Types.ObjectId, ref: "User", required: true, index: true })
  organiserId!: Types.ObjectId;

  @Prop({ type: String, required: true })
  spec!: string;

  @Prop({ type: Date, required: true })
  deadline!: Date;

  @Prop({ type: Number, required: true, min: 1 })
  minQty!: number;

  @Prop({ type: String, enum: GROUP_ORDER_PAY_MODE_VALUES, required: true })
  payMode!: string;

  @Prop({ type: [GroupOrderMemberSchema], default: [] })
  members!: GroupOrderMember[];

  @Prop({ type: String, default: null })
  dyeLotRef!: string | null;

  @Prop({ type: String, required: true })
  joinToken!: string;

  @Prop({
    type: String,
    enum: GROUP_ORDER_STATUS_VALUES,
    default: "open",
    index: true,
  })
  status!: string;
}

export const GroupOrderSchema = SchemaFactory.createForClass(GroupOrder);
GroupOrderSchema.index({ joinToken: 1 }, { unique: true });
GroupOrderSchema.index({ status: 1, deadline: 1 });
// No DELETE endpoint (Requirement 8.6)
