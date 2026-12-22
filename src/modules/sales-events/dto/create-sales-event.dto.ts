import {
  IsArray,
  IsDate,
  IsIn,
  IsInt,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";
import {
  DISCOUNT_RULE_TYPE_VALUES,
  APPLIES_TO_VALUES,
} from "../schemas/sales-event.schema";

export class CreateDiscountRuleDto {
  @IsIn(DISCOUNT_RULE_TYPE_VALUES as unknown as string[])
  type!: string;

  @IsNumber()
  @Min(0)
  value!: number;

  @IsIn(APPLIES_TO_VALUES as unknown as string[])
  @IsOptional()
  appliesTo?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  targetIds?: string[];

  @IsString()
  @IsOptional()
  couponCode?: string | null;

  @IsInt()
  @Min(1)
  @IsOptional()
  maxRedemptions?: number | null;

  @IsInt()
  @Min(1)
  @IsOptional()
  maxRedemptionsPerCustomer?: number;

  @IsInt()
  @Min(0)
  @IsOptional()
  floorPrice?: number | null;

  @IsInt()
  @Min(1)
  @IsOptional()
  qtyCapPerOrder?: number | null;

  @IsArray()
  @IsMongoId({ each: true })
  @IsOptional()
  excludedVariantIds?: string[];
}

export class CreateSalesEventDto {
  @IsMongoId()
  @IsOptional()
  countryId?: string | null;

  @IsArray()
  @IsMongoId({ each: true })
  @IsOptional()
  storeIds?: string[];

  @IsString()
  name!: string;

  @IsString()
  @IsOptional()
  description?: string | null;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateDiscountRuleDto)
  @IsOptional()
  discountRules?: CreateDiscountRuleDto[];

  @IsInt()
  @Min(1)
  @IsOptional()
  stackingCap?: number;

  @Type(() => Date)
  @IsDate()
  startAt!: Date;

  @Type(() => Date)
  @IsDate()
  endAt!: Date;

  @IsString()
  timezone!: string;
}
