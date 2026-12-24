import {
  IsArray,
  IsEmail,
  IsMongoId,
  IsObject,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";
import { IsMinorUnit } from "../../../shared/decorators";
import { CreateOrderLineDto } from "./create-order-line.dto";
import { CreateOrderGiftDto } from "./create-order-gift.dto";

export class CreateOrderDto {
  /** The store the order is placed against. */
  @IsMongoId()
  storeId!: string;

  /** Country this order belongs to. */
  @IsMongoId()
  countryId!: string;

  /** Authenticated buyer; omit for guest checkout. */
  @IsMongoId()
  @IsOptional()
  customerId?: string;

  /** Guest contact email; required when customerId is absent. */
  @IsEmail()
  @IsOptional()
  guestEmail?: string;

  /** Order lines — at least one item required. */
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateOrderLineDto)
  lines!: CreateOrderLineDto[];

  /**
   * Delivery fee in minor currency units.
   * Defaults to 0 when omitted.
   */
  @IsMinorUnit()
  @Min(0)
  @IsOptional()
  deliveryFee?: number;

  /** Delivery method label (e.g. "standard", "express"). */
  @IsString()
  @IsOptional()
  deliveryMethod?: string;

  /** Delivery address — fields per DeliveryAddressDto shape. */
  @IsObject()
  @IsOptional()
  deliveryAddress?: Record<string, unknown>;

  /** Staff or system notes attached to the order. */
  @IsString()
  @IsOptional()
  notes?: string;

  /**
   * Optional gift decoration (Phase 2 / Requirement 10.1).
   * When present, OrdersService validates the Country's
   * `featureFlags.giftsEnabled` flag before creating the Order
   * (Requirement 10.2) and persists both the gift fields and — where it
   * differs — `gift.deliveryCountryId` alongside the Order's own
   * `countryId` (Requirement 10.5).
   */
  @ValidateNested()
  @IsOptional()
  @Type(() => CreateOrderGiftDto)
  gift?: CreateOrderGiftDto;

  /**
   * Loyalty points redemption requested for this order (Phase 4).
   * When present, OrdersService calls LoyaltyService.redeemPoints() and
   * deducts the returned discount from the order total.
   * Both fields must be provided together.
   */
  @IsOptional()
  loyaltyPointsToRedeem?: number;

  @IsOptional()
  loyaltyRedemptionRateMinorUnits?: number;

  /**
   * Optional coupon code to apply at checkout.
   * Validated and consumed by CouponsService inside OrdersService.
   */
  @IsString()
  @IsOptional()
  couponCode?: string;
}
