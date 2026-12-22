import { IsMongoId, IsInt, IsString, Min } from 'class-validator';
import { IsMinorUnit } from '../../../shared/decorators';

export class CreateOrderLineDto {
  @IsMongoId()
  variantId!: string;

  @IsMongoId()
  storeProductId!: string;

  /** Number of units ordered. Must be a positive integer ≥ 1. */
  @IsInt()
  @Min(1)
  qty!: number;

  /**
   * Unit price in minor currency units — snapshotted at order creation time.
   * This value is frozen and never re-resolved after the order is placed.
   */
  @IsMinorUnit()
  @Min(1)
  unitPrice!: number;

  /** ISO 4217 currency code (e.g. 'NGN', 'USD'). */
  @IsString()
  currency!: string;
}
