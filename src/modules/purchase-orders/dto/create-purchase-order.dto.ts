import {
  IsArray,
  IsDateString,
  IsIn,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

/** DTO for a single line item within a CreatePurchaseOrderDto. */
export class CreatePurchaseOrderLineDto {
  /** Variant being ordered. */
  @IsMongoId()
  variantId!: string;

  /** Number of units to order (minimum 1). */
  @IsNumber()
  @Min(1)
  orderedQty!: number;

  /** Unit cost in minor currency units (e.g. cents). */
  @IsNumber()
  @Min(0)
  unitCost!: number;
}

/** DTO for a single landed-cost entry within a CreatePurchaseOrderDto. */
export class CreateLandedCostEntryDto {
  /** Cost category. */
  @IsString()
  @IsIn(['freight', 'duties', 'insurance', 'other'])
  type!: string;

  /** Amount in minor currency units. */
  @IsNumber()
  @Min(0)
  amount!: number;
}

/**
 * CreatePurchaseOrderDto — POST /api/v1/purchase-orders
 *
 * Requirements 4.1, 4.2: store_manager+ may create a PO; the referenced
 * supplier must be active (validated in the service layer).  subtotal and
 * landedCostTotal are computed server-side and must NOT be provided by the
 * caller.
 */
export class CreatePurchaseOrderDto {
  /** Supplying vendor (must be active). */
  @IsMongoId()
  supplierId!: string;

  /** Destination store for the stock. */
  @IsMongoId()
  storeId!: string;

  /** Country scope. */
  @IsMongoId()
  countryId!: string;

  /** At least one line is required. */
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreatePurchaseOrderLineDto)
  lines!: CreatePurchaseOrderLineDto[];

  /** Optional additional cost components. */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateLandedCostEntryDto)
  landedCosts?: CreateLandedCostEntryDto[];

  /** ISO 4217 currency code. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(10)
  currency!: string;

  /** Expected date the goods arrive at the store (ISO 8601). */
  @IsOptional()
  @IsDateString()
  expectedDeliveryDate?: string | null;

  /** Free-form notes. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;
}
