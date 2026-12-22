import {
  ArrayMinSize,
  IsArray,
  IsInt,
  IsMongoId,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";

import { PosPaymentDto } from "./pos-payment.dto";

/** One line of a walk-in POS order (Requirement 8.3). */
export class PosOrderLineDto {
  @IsMongoId()
  variantId!: string;

  @IsMongoId()
  storeProductId!: string;

  @IsInt()
  @Min(1)
  qty!: number;
}

/**
 * CreatePosOrderDto — POST /api/v1/pos/orders payload (Task 12.2).
 *
 * `countryId` is required so the FeatureFlagGuard can resolve the Country's
 * `posEnabled` flag before the handler runs (Requirement 8.1).
 */
export class CreatePosOrderDto {
  @IsMongoId()
  storeId!: string;

  @IsMongoId()
  countryId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => PosOrderLineDto)
  lines!: PosOrderLineDto[];

  @ValidateNested()
  posPayment!: PosPaymentDto;

  @IsInt()
  @Min(0)
  @IsOptional()
  deliveryFee?: number;

  @IsObject()
  @IsOptional()
  deliveryAddress?: Record<string, unknown>;

  @IsString()
  @IsOptional()
  notes?: string | null;

  /** Optional idempotency key for terminal replays. */
  @IsUUID()
  @IsOptional()
  idempotencyKey?: string;
}
