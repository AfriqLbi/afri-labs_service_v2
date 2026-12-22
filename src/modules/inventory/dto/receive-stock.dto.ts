import { IsMongoId, IsInt, IsOptional, IsString, Min } from 'class-validator';
import { IsMinorUnit } from '../../../shared/decorators';

export class ReceiveStockDto {
  @IsMongoId()
  storeId!: string;

  @IsMongoId()
  variantId!: string;

  /** Number of units received. Must be a positive integer ≥ 1. */
  @IsInt()
  @Min(1)
  qty!: number;

  /**
   * Unit cost in minor currency units (e.g. kobo, cents).
   * Optional — omit for transfers or adjustments without a cost basis.
   */
  @IsOptional()
  @IsMinorUnit()
  unitCost?: number;

  /** Free-text reference label (e.g. PO number, supplier name). */
  @IsString()
  reference!: string;

  /** External document / entity ID this movement relates to. */
  @IsString()
  referenceId!: string;

  @IsOptional()
  @IsString()
  notes?: string;
}
