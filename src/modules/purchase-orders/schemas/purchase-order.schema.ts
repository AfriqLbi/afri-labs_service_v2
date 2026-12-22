import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type PurchaseOrderDocument = PurchaseOrder & Document;

/** A single line item on a PurchaseOrder. */
@Schema({ _id: true })
export class PurchaseOrderLine {
  /** Variant being ordered. */
  @Prop({ type: Types.ObjectId, ref: 'Variant', required: true })
  variantId!: Types.ObjectId;

  /** Number of units ordered (minimum 1). */
  @Prop({ type: Number, required: true, min: 1 })
  orderedQty!: number;

  /** Number of units received so far (cumulative across receive calls). */
  @Prop({ type: Number, default: 0 })
  receivedQty!: number;

  /** Unit cost in minor currency units (e.g. cents). */
  @Prop({ type: Number, required: true, min: 0 })
  unitCost!: number;
}

export const PurchaseOrderLineSchema =
  SchemaFactory.createForClass(PurchaseOrderLine);

/** A single landed-cost entry attached to a PurchaseOrder. */
@Schema({ _id: true })
export class LandedCostEntry {
  /** Cost category: freight | duties | insurance | other. */
  @Prop({ type: String, required: true })
  type!: string;

  /** Amount in minor currency units. */
  @Prop({ type: Number, required: true, min: 0 })
  amount!: number;
}

export const LandedCostEntrySchema =
  SchemaFactory.createForClass(LandedCostEntry);

/**
 * PurchaseOrder schema — Requirements 4.1, 4.4
 *
 * Tracks inbound stock orders from a Supplier.  Monetary values are stored as
 * non-negative integers in minor currency units throughout.
 *
 * Indexes: index(supplierId), index(storeId), index(countryId), index(status)
 * No DELETE endpoint — HTTP 405 (Requirement 4.4)
 */
@Schema({ timestamps: true, collection: 'purchaseorders' })
export class PurchaseOrder {
  /** Supplying vendor. */
  @Prop({ type: Types.ObjectId, ref: 'Supplier', required: true, index: true })
  supplierId!: Types.ObjectId;

  /** Store that will receive the stock. */
  @Prop({ type: Types.ObjectId, ref: 'Store', required: true, index: true })
  storeId!: Types.ObjectId;

  /** Country scope for this PO. */
  @Prop({ type: Types.ObjectId, ref: 'Country', required: true, index: true })
  countryId!: Types.ObjectId;

  /** Line items. */
  @Prop({ type: [PurchaseOrderLineSchema], default: [] })
  lines!: PurchaseOrderLine[];

  /** Additional cost components beyond unit cost (freight, duties, etc.). */
  @Prop({ type: [LandedCostEntrySchema], default: [] })
  landedCosts!: LandedCostEntry[];

  /**
   * Sum of (orderedQty × unitCost) across all lines, in minor currency units.
   * Computed at creation time and updated on edits.
   */
  @Prop({ type: Number, required: true })
  subtotal!: number;

  /**
   * Sum of all landedCosts[].amount, in minor currency units.
   * Defaults to 0 when no landed costs are specified.
   */
  @Prop({ type: Number, default: 0 })
  landedCostTotal!: number;

  /** ISO 4217 currency code (e.g. "NGN", "GHS"). */
  @Prop({ type: String, required: true })
  currency!: string;

  /**
   * Lifecycle status.
   *
   * draft            → PO is being prepared; can still be edited / cancelled
   * sent             → PO has been dispatched to the supplier; cancellable
   * partially_received → Some lines have been received but not all
   * received         → All ordered quantities have been received
   * cancelled        → PO was cancelled before full receipt
   */
  @Prop({
    type: String,
    enum: ['draft', 'sent', 'partially_received', 'received', 'cancelled'],
    default: 'draft',
    index: true,
  })
  status!: string;

  /** Anticipated date the goods will arrive at the store. */
  @Prop({ type: Date, default: null })
  expectedDeliveryDate!: Date | null;

  /** Free-form notes visible to store managers. */
  @Prop({ type: String, default: null })
  notes!: string | null;
}

export const PurchaseOrderSchema = SchemaFactory.createForClass(PurchaseOrder);
