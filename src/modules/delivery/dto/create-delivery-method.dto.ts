import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Min,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";

import {
  DELIVERY_METHOD_TYPE_VALUES,
  DeliveryMethodType,
} from "../schemas/delivery-method.schema";

/**
 * Embedded estimated delivery window for create/update DTOs.
 */
export class EstimatedDaysDto {
  @IsInt()
  @Min(0)
  min!: number;

  @IsInt()
  @Min(0)
  max!: number;
}

/**
 * Request body for `POST /api/v1/delivery-methods` (Requirement 6.1).
 *
 * `countryId` and `companyId` scope is validated in the service layer for
 * country_manager callers (Requirement 6.6).
 */
export class CreateDeliveryMethodDto {
  @IsMongoId()
  countryId!: string;

  @IsMongoId()
  companyId!: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsEnum(DELIVERY_METHOD_TYPE_VALUES)
  type!: DeliveryMethodType;

  /** Carrier name (e.g. "DHL"). Leave null for own-rider operations. */
  @IsString()
  @IsOptional()
  carrier?: string | null;

  @ValidateNested()
  @Type(() => EstimatedDaysDto)
  @IsObject()
  estimatedDays!: EstimatedDaysDto;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  /**
   * Minimum order value (minor units) that qualifies for free delivery.
   * Null means no threshold applies.
   */
  @IsNumber({ allowInfinity: false, allowNaN: false })
  @Min(0)
  @IsOptional()
  freeDeliveryThresholdMinorUnits?: number | null;

  /** ISO 4217 currency code for fees (e.g. "NGN", "GBP"). Defaults to "NGN". */
  @IsString()
  @Length(3, 3)
  @Matches(/^[A-Z]{3}$/)
  @IsOptional()
  currency?: string;
}
