import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type SupplierDocument = Supplier & Document;

/** Embedded address object on a Supplier. */
@Schema({ _id: false })
export class SupplierAddress {
  @Prop({ type: String })
  line1?: string;

  @Prop({ type: String })
  line2?: string;

  @Prop({ type: String })
  city?: string;

  @Prop({ type: String })
  state?: string;

  @Prop({ type: String })
  country?: string;

  @Prop({ type: String })
  postalCode?: string;
}

export const SupplierAddressSchema = SchemaFactory.createForClass(SupplierAddress);

/**
 * Supplier schema — Requirement 3.1
 *
 * Tracks supplier contact, country, and currency details so that
 * PurchaseOrders can reference a canonical supplier record.
 *
 * Indexes: index(companyId), index(status)
 * No DELETE endpoint — HTTP 405 (Requirement 3.4)
 */
@Schema({ timestamps: true, collection: 'suppliers' })
export class Supplier {
  @Prop({ type: Types.ObjectId, ref: 'Company', required: true, index: true })
  companyId!: Types.ObjectId;

  @Prop({ required: true })
  name!: string;

  @Prop({ type: String, default: null })
  contactName!: string | null;

  @Prop({ type: String, default: null })
  contactEmail!: string | null;

  @Prop({ type: String, default: null })
  contactPhone!: string | null;

  /** ISO 3166-1 alpha-2 country code (exactly 2 characters). */
  @Prop({ required: true, minlength: 2, maxlength: 2, uppercase: true })
  countryCode!: string;

  /** ISO 4217 currency code. */
  @Prop({ required: true })
  currency!: string;

  @Prop({ type: SupplierAddressSchema, default: () => ({}) })
  address!: SupplierAddress;

  @Prop({ type: String, default: null })
  taxId!: string | null;

  @Prop({ type: String, default: null })
  notes!: string | null;

  @Prop({
    type: String,
    enum: ['active', 'inactive'],
    default: 'active',
    index: true,
  })
  status!: string;
}

export const SupplierSchema = SchemaFactory.createForClass(Supplier);
