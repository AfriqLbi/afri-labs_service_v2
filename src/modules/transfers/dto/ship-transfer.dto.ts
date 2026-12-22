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
 * Shipped quantity for a single transfer line.
 *
 * `qtyShipped` may differ from `qtyRequested` when a partial shipment is
 * dispatched; the service records the actual dispatched quantity and
 * performs the corresponding StockLevel mutations within a single MongoDB
 * transaction (Requirement 1.3).
 */
export class ShipTransferLineDto {
  @IsMongoId()
  variantId!: string;

  @IsInt()
  @Min(0)
  qtyShipped!: number;

  /** Per-unit cost from the source store's averageCost, in minor currency units. */
  @IsInt()
  @Min(0)
  @IsOptional()
  unitCost?: number;
}

/**
 * ShipTransferDto — PATCH /api/v1/transfers/:id/ship payload.
 *
 * Records the actual quantities dispatched from the source store and
 * triggers the `transfer_out` StockMovement + onHand decrement at source
 * plus inTransit increment at destination (Requirement 1.3).
 */
export class ShipTransferDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ShipTransferLineDto)
  lines!: ShipTransferLineDto[];

  @IsString()
  @MaxLength(2000)
  @IsOptional()
  notes?: string | null;
}
