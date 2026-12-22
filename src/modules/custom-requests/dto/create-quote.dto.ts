import {
  IsArray,
  IsDate,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";

/**
 * A single line within a quote (Requirement 4.1).
 * All monetary values are non-negative integers in minor currency units.
 */
export class CreateQuoteLineDto {
  @IsString()
  description!: string;

  @IsNumber()
  @Min(1)
  qty!: number;

  /** Unit price in minor currency units (integer, non-negative). */
  @IsNumber()
  @Min(0)
  unitPrice!: number;

  /** ISO 4217 currency code for this line. */
  @IsString()
  currency!: string;
}

/**
 * DTO for creating a new Quote against a CustomRequest (Requirement 4.1).
 *
 * `version` and `total` are computed server-side and must NOT be supplied
 * by the caller:
 *   - version = MAX(version) + 1 for the customRequestId
 *   - total   = sum(line.qty * line.unitPrice) + deliveryFee
 *
 * The Quote is created with status = 'draft'.
 */
export class CreateQuoteDto {
  /** Resolved from the route param :id by the controller. */
  @IsMongoId()
  customRequestId!: string;

  /**
   * Store the quote belongs to. Optional on the wire — the controller
   * defaults it to the parent CustomRequest's store when omitted.
   */
  @IsMongoId()
  @IsOptional()
  storeId?: string;

  /**
   * Country the quote belongs to. Optional on the wire — the controller
   * defaults it to the parent CustomRequest's country when omitted.
   */
  @IsMongoId()
  @IsOptional()
  countryId?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateQuoteLineDto)
  lines!: CreateQuoteLineDto[];

  /** Delivery fee in minor currency units (integer, non-negative). Defaults to 0. */
  @IsNumber()
  @Min(0)
  @IsOptional()
  deliveryFee?: number;

  /** ISO 4217 currency code for the entire quote. */
  @IsString()
  currency!: string;

  /** Date/time after which this quote automatically expires. */
  @IsDate()
  @Type(() => Date)
  validUntil!: Date;

  @IsString()
  @IsOptional()
  notes?: string;
}
