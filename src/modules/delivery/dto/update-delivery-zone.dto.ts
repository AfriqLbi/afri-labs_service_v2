import {
  IsArray,
  IsEnum,
  IsInt,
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
} from '../schemas/delivery-zone.schema';
import { FeeRuleDto } from './create-delivery-zone.dto';

/**
 * Request body for `PATCH /api/v1/delivery-methods/:id/zones/:zoneId`.
 * All fields are optional — only supplied fields are applied (Requirement 6.2).
 */
export class UpdateDeliveryZoneDto {
  @IsString()
  @IsOptional()
  name?: string;

  @IsEnum(ZONE_MATCH_TYPE_VALUES)
  @IsOptional()
  matchType?: ZoneMatchType;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  matchValues?: string[];

  @ValidateNested()
  @Type(() => FeeRuleDto)
  @IsObject()
  @IsOptional()
  feeRule?: FeeRuleDto;

  @IsInt()
  @Min(0)
  @IsOptional()
  sortOrder?: number;
}
