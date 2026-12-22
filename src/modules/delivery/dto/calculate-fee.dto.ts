import {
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

/**
 * The delivery address fields used for zone matching.
 *
 * The service matches zones using one of three strategies:
 *   - `country_code`  — ISO 3166-1 alpha-2 (e.g. "NG")
 *   - `region`        — State / province name (e.g. "Lagos")
 *   - `postal_prefix` — Leading digits of postal code (e.g. "10")
 *
 * All three are optional at the DTO level; the zone-matching algorithm only
 * uses the field that corresponds to the zone's `matchType`.
 */
export class DeliveryAddressDto {
  /** ISO 3166-1 alpha-2 country code. Required for country_code zones. */
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  countryCode?: string;

  /** State or province name. Required for region zones. */
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  region?: string;

  /** Postal code or prefix. Required for postal_prefix zones. */
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  postalCode?: string;
}

/**
 * Request body for `POST /api/v1/delivery-methods/:id/calculate-fee`.
 *
 * Requirements: 6.3, 6.4, 6.5
 */
export class CalculateFeeDto {
  /** ID of the DeliveryMethod to calculate against. */
  @IsMongoId()
  deliveryMethodId!: string;

  /** Delivery address used for zone matching. */
  @ValidateNested()
  @Type(() => DeliveryAddressDto)
  @IsObject()
  deliveryAddress!: DeliveryAddressDto;

  /**
   * Total weight of the shipment in grams (non-negative integer).
   * Used for weight_based fee rules.
   */
  @IsNumber({ allowInfinity: false, allowNaN: false })
  @Min(0)
  weightGrams!: number;

  /**
   * Total order value in minor currency units (non-negative integer).
   * Used for value_based fee rules and free-delivery threshold checks.
   */
  @IsNumber({ allowInfinity: false, allowNaN: false })
  @Min(0)
  orderValueMinorUnits!: number;
}
