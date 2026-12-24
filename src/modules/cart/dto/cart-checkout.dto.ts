import {
  IsMongoId,
  IsOptional,
  IsString,
  IsObject,
  IsNumber,
  Min,
  IsNotEmpty,
  IsEmail,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";
import { ApiPropertyOptional, ApiProperty } from "@nestjs/swagger";

class GiftDto {
  @ApiProperty() @IsString() @IsNotEmpty() recipientName!: string;
  @ApiProperty() @IsEmail() recipientEmail!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() message?: string;
  @ApiPropertyOptional() @IsOptional() hidePrices?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() deliveryCountryId?: string;
}

export class CartCheckoutDto {
  /** Guest session ID — required when calling unauthenticated. */
  @ApiPropertyOptional({ description: "Guest session ID — omit for authenticated customers" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  sessionId?: string;

  @ApiPropertyOptional({ description: "Guest contact email — required for unauthenticated checkout" })
  @IsOptional()
  @IsEmail()
  guestEmail?: string;

  @ApiPropertyOptional({ description: "Delivery fee in minor currency units" })
  @IsOptional()
  @IsNumber()
  @Min(0)
  deliveryFee?: number;

  @ApiPropertyOptional({ description: "Delivery method label" })
  @IsOptional()
  @IsString()
  deliveryMethod?: string;

  @ApiPropertyOptional({ description: "Delivery address object" })
  @IsOptional()
  @IsObject()
  deliveryAddress?: Record<string, unknown>;

  @ApiPropertyOptional({ description: "Staff or customer notes" })
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional({ description: "Optional coupon code to apply" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  couponCode?: string;

  @ApiPropertyOptional({ description: "Loyalty points to redeem" })
  @IsOptional()
  @IsNumber()
  @Min(0)
  loyaltyPointsToRedeem?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  loyaltyRedemptionRateMinorUnits?: number;

  @ApiPropertyOptional({ description: "Gift decoration" })
  @IsOptional()
  @ValidateNested()
  @Type(() => GiftDto)
  gift?: GiftDto;
}
