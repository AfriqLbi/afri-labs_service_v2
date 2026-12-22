import {
  IsArray,
  IsEmail,
  IsMongoId,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

/**
 * DTO for submitting a new custom request (Requirements 3.1, 3.3).
 *
 * Either `customerId` (authenticated) or `guestEmail` (guest) should be
 * supplied by the controller after resolving the caller's identity.
 */
export class CreateCustomRequestDto {
  @IsMongoId()
  storeId!: string;

  @IsMongoId()
  countryId!: string;

  /** Authenticated customer's userId — set by controller from JWT subject. */
  @IsMongoId()
  @IsOptional()
  customerId?: string;

  /** Guest contact email — required when customerId is absent. */
  @IsEmail()
  @IsOptional()
  guestEmail?: string;

  @IsString()
  title!: string;

  @IsString()
  description!: string;

  /**
   * Free-form measurement map, e.g. { "chest_cm": 92, "waist_cm": 76 }.
   * Values are non-negative numbers.
   */
  @IsObject()
  @IsOptional()
  measurements?: Record<string, number>;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  referenceImageUrls?: string[];

  /** Optional buyer budget in minor currency units. */
  @IsNumber()
  @Min(0)
  @IsOptional()
  budget?: number;

  @IsString()
  currency!: string;

  @IsString()
  @IsOptional()
  notes?: string;
}
