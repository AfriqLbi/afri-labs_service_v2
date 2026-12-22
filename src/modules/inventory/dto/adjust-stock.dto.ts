import { IsMongoId, IsInt, IsOptional, IsString, IsIn, Min } from 'class-validator';

const ADJUSTMENT_TYPES = ['adjustment', 'damage', 'loss'] as const;
type AdjustmentType = (typeof ADJUSTMENT_TYPES)[number];

export class AdjustStockDto {
  @IsMongoId()
  storeId!: string;

  @IsMongoId()
  variantId!: string;

  /** Movement type — only adjustment types are accepted via this DTO. */
  @IsIn(ADJUSTMENT_TYPES)
  type!: AdjustmentType;

  /** Number of units to adjust. Must be a positive integer ≥ 1. */
  @IsInt()
  @Min(1)
  qty!: number;

  /** Free-text reference label. */
  @IsString()
  reference!: string;

  /** External document / entity ID this movement relates to. */
  @IsString()
  referenceId!: string;

  @IsOptional()
  @IsString()
  notes?: string;
}
