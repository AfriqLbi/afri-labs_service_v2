import {
  IsArray,
  IsMongoId,
  IsNumber,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

/** Quantity received for a single variant in a PO receive call. */
export class ReceiveStockLineDto {
  /** The variant being received. */
  @IsMongoId()
  variantId!: string;

  /** Number of units received in this delivery (minimum 1). */
  @IsNumber()
  @Min(1)
  qtyReceived!: number;
}

/**
 * ReceiveStockDto — PATCH /api/v1/purchase-orders/:id/receive
 *
 * Requirement 4.3: store_staff+ can record the quantities received for each
 * variant against an open PO.  The service layer runs this inside a MongoDB
 * transaction, updates StockLevel and writes StockMovements.
 */
export class ReceiveStockDto {
  /**
   * Lines to receive.  Each entry maps a variantId to the number of units
   * received in this delivery.  Only variants that are on the PO need to be
   * included; unlisted lines are left unchanged.
   */
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReceiveStockLineDto)
  lines!: ReceiveStockLineDto[];
}
