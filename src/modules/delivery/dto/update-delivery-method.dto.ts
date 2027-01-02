import {
  IsBoolean,
  IsEnum,
  IsInt,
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
import { EstimatedDaysDto } from "./create-delivery-method.dto";

/**
 * Request body for `PATCH /api/v1/delivery-methods/:id`.
 * All fields are optional — only supplied fields are applied (Requirement 6.1).
 */
export class UpdateDeliveryMethodDto {
  @IsString()
  @IsOptional()
  name?: string;

  @IsEnum(DELIVERY_METHOD_TYPE_VALUES)
  @IsOptional()
  type?: DeliveryMethodType;

  @IsString()
  @IsOptional()
  carrier?: string | null;

  @ValidateNested()
  @Type(() => EstimatedDaysDto)
  @IsObject()
  @IsOptional()
  estimatedDays?: EstimatedDaysDto;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @IsNumber({ allowInfinity: false, allowNaN: false })
  @Min(0)
  @IsOptional()
  freeDeliveryThresholdMinorUnits?: number | null;

  /** ISO 4217 currency code for fees (e.g. "NGN", "GBP"). */
  @IsString()
  @Length(3, 3)
  @Matches(/^[A-Z]{3}$/)
  @IsOptional()
  currency?: string;
}
