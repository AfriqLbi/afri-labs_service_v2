import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsBoolean,
  IsObject,
  IsInt,
  Min,
} from "class-validator";

export class UpdateVariantDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  storeProductId?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  storeId?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  sku?: string;

  @IsOptional()
  @IsObject()
  attributes?: Record<string, string>;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  /**
   * Variant weight in grams. Used for weight-based shipping fee calculation.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  weightGrams?: number;
}
