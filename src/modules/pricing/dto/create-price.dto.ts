import {
  IsString,
  IsMongoId,
  Min,
  IsOptional,
  IsISO8601,
  Length,
} from "class-validator";
import { IsMinorUnit } from "../../../shared/decorators";

export class CreatePriceDto {
  @IsMongoId()
  storeId!: string;

  @IsMongoId()
  variantId!: string;

  /**
   * Price in minor currency units (e.g. kobo, cents).
   * Must be a positive integer ≥ 1.
   */
  @IsMinorUnit()
  @Min(1)
  price!: number;

  /** ISO 4217 currency code, exactly 3 characters (e.g. 'NGN', 'USD'). */
  @IsString()
  @Length(3, 3)
  currency!: string;

  @IsOptional()
  @IsISO8601()
  effectiveFrom?: string;

  @IsOptional()
  @IsISO8601()
  effectiveTo?: string;
}
