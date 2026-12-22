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
 * One line in a transfer draft.
 *
 * `qtyRequested` must be at least 1 (Requirement 1.1 — lines[].qtyRequested
 * min: 1). `unitCost` is optional at creation; it is captured from the
 * source store's `StockLevel.averageCost` when the transfer is shipped.
 */
export class CreateTransferLineDto {
  @IsMongoId()
  variantId!: string;

  @IsInt()
  @Min(1)
  qtyRequested!: number;

  /** Per-unit cost override in minor currency units; defaults to 0. */
  @IsInt()
  @Min(0)
  @IsOptional()
  unitCost?: number;
}

/**
 * CreateTransferDto — POST /api/v1/transfers payload (design.md § TransfersModule).
 *
 * The service derives `countryId`, `companyId`, and `requestedBy` from the
 * authenticated user's context and the referenced stores; callers supply only
 * the routing identifiers and the transfer lines.
 */
export class CreateTransferDto {
  @IsMongoId()
  fromStoreId!: string;

  @IsMongoId()
  toStoreId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateTransferLineDto)
  lines!: CreateTransferLineDto[];

  /**
   * Total landed cost for the shipment in minor currency units.
   * Pro-rated across received units at receive time (Requirement 1.4).
   */
  @IsInt()
  @Min(0)
  @IsOptional()
  landedCostTotal?: number;

  @IsString()
  @MaxLength(2000)
  @IsOptional()
  notes?: string | null;
}
