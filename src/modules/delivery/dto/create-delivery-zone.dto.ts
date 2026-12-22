import {
  IsArray,
  IsEnum,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

import {
  ZONE_MATCH_TYPE_VALUES,
  ZoneMatchType,
  FEE_RULE_TYPE_VALUES,
  FeeRuleType,
} from '../schemas/delivery-zone.schema';

/**
 * Embedded fee rule for create/update zone DTOs.
 */
export class FeeRuleDto {
  @IsEnum(FEE_RULE_TYPE_VALUES)
  type!: FeeRuleType;

  /** Required when type = 'flat'. Minor currency units. */
  @IsNumber({ allowInfinity: false, allowNaN: false })
  @Min(0)
  @IsOptional()
  flatFee?: number | null;

  /** Required when type = 'weight_based'. Minor currency units per kg. */
  @IsNumber({ allowInfinity: false, allowNaN: false })
  @Min(0)
  @IsOptional()
  perKgFee?: number | null;

  /** Required when type = 'value_based'. Basis points (1% = 100). */
  @IsNumber({ allowInfinity: false, allowNaN: false })
  @Min(0)
  @IsOptional()
  percentOfValue?: number | null;
}

/**
 * Request body for `POST /api/v1/delivery-methods/:id/zones` (Requirement 6.2).
 *
 * `countryId` scope is validated in the service layer for country_manager
 * callers (Requirement 6.6).
 */
export class CreateDeliveryZoneDto {
  /**
   * The delivery method this zone belongs to.
   * When posted to `/delivery-methods/:id/zones`, the controller should
   * inject `:id` here before calling the service.
   */
  @IsMongoId()
  deliveryMethodId!: string;

  @IsMongoId()
  countryId!: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsEnum(ZONE_MATCH_TYPE_VALUES)
  matchType!: ZoneMatchType;

  /**
   * Values used for matching (e.g. ['NG'] for country_code, ['Lagos'] for
   * region, ['10'] for postal_prefix).
   */
  @IsArray()
  @IsString({ each: true })
  matchValues!: string[];

  @ValidateNested()
  @Type(() => FeeRuleDto)
  @IsObject()
  feeRule!: FeeRuleDto;

  /** Lower values are evaluated first. Defaults to 0. */
  @IsInt()
  @Min(0)
  @IsOptional()
  sortOrder?: number;
}
