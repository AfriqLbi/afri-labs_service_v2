import {
  IsString,
  IsNotEmpty,
  IsEnum,
  IsNumber,
  Min,
  IsOptional,
  IsMongoId,
  IsBoolean,
  IsDateString,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { COUPON_DISCOUNT_TYPE_VALUES } from "../schemas/coupon.schema";

export class CreateCouponDto {
  @ApiProperty() @IsMongoId() companyId!: string;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() countryId?: string;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() storeId?: string;

  @ApiProperty({ description: "Coupon code, e.g. SAVE10" })
  @IsString() @IsNotEmpty() code!: string;

  @ApiProperty({ enum: COUPON_DISCOUNT_TYPE_VALUES })
  @IsEnum(COUPON_DISCOUNT_TYPE_VALUES) discountType!: "percent" | "fixed" | "free_delivery";

  @ApiProperty({ description: "Discount value (basis points for percent, minor units for fixed)" })
  @IsNumber() @Min(0) value!: number;

  @ApiPropertyOptional({ description: "Minimum order subtotal in minor units", default: 0 })
  @IsOptional() @IsNumber() @Min(0) minimumOrderValue?: number;

  @ApiPropertyOptional({ description: "Max total uses. null = unlimited" })
  @IsOptional() @IsNumber() @Min(1) maxUses?: number;

  @ApiPropertyOptional({ description: "Max uses per customer. null = unlimited", default: 1 })
  @IsOptional() @IsNumber() @Min(1) maxUsesPerCustomer?: number;

  @ApiPropertyOptional() @IsOptional() @IsDateString() startsAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() expiresAt?: string;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;
}
