import {
  IsArray,
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  CreateLandedCostEntryDto,
  CreatePurchaseOrderLineDto,
} from './create-purchase-order.dto';

/**
 * UpdatePurchaseOrderDto — PATCH /api/v1/purchase-orders/:id
 *
 * Requirement 4.2: updates are only allowed when the PO status is `draft`.
 * All fields are optional — partial updates are supported.  subtotal and
 * landedCostTotal are recomputed server-side when lines or landedCosts change.
 */
export class UpdatePurchaseOrderDto {
  /** Replace line items entirely (subtotal will be recomputed). */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreatePurchaseOrderLineDto)
  lines?: CreatePurchaseOrderLineDto[];

  /** Replace landed-cost entries entirely (landedCostTotal will be recomputed). */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateLandedCostEntryDto)
  landedCosts?: CreateLandedCostEntryDto[];

  /** ISO 4217 currency code. */
  @IsOptional()
  @IsString()
  @MaxLength(10)
  currency?: string;

  /** Updated expected delivery date (ISO 8601). */
  @IsOptional()
  @IsDateString()
  expectedDeliveryDate?: string | null;

  /** Updated notes. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;

  /**
   * Allow advancing the PO to `sent` status from `draft`.
   * Cancellation is handled by the dedicated `/cancel` endpoint.
   */
  @IsOptional()
  @IsIn(['draft', 'sent'])
  status?: string;
}
