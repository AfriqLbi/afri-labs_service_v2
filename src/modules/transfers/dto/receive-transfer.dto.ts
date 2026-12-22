import {
  ArrayMinSize,
  IsArray,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";

/**
 * Received quantity for a single transfer line.
 *
 * `qtyReceived` is the count physically verified at the destination store.
 * A difference between `qtyShipped` and `qtyReceived` becomes the line's
 * `variance` and may trigger `status = discrepancy` (Requirement 1.4, 1.5).
 */
export class ReceiveTransferLineDto {
  @IsMongoId()
  variantId!: string;

  @IsInt()
  @Min(0)
  qtyReceived!: number;
}

/**
 * ReceiveTransferDto — PATCH /api/v1/transfers/:id/receive payload.
 *
 * The service executes the full receive transaction within a single MongoDB
 * session: inTransit decrement, onHand increment, weighted-average cost
 * recalculation, `transfer_in` StockMovement, variance computation, and
 * automatic transition to `closed` or `discrepancy` (Requirement 1.4).
 */
export class ReceiveTransferDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ReceiveTransferLineDto)
  lines!: ReceiveTransferLineDto[];

  @IsString()
  @MaxLength(2000)
  @IsOptional()
  notes?: string | null;
}
