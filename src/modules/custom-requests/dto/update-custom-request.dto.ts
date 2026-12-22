import {
  IsArray,
  IsMongoId,
  IsObject,
  IsOptional,
  IsString,
} from 'class-validator';

/**
 * DTO for patching a CustomRequest.
 *
 * All fields are optional. The service enforces the price-lock and
 * measurements-lock rules when `priceLocked` or `measurementsLocked` are
 * set on the document (Requirement 4.6).
 *
 * Note: `lines` here refers to quote-line unitPrice mutations on the custom
 * request context, not order lines. The service rejects any payload that
 * includes `lines` when `priceLocked = true`, and rejects payloads with
 * `measurements` when `measurementsLocked = true`.
 */
export class UpdateCustomRequestDto {
  @IsString()
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  description?: string;

  /**
   * Updated measurement map. Rejected with PRICE_LOCKED when
   * `measurementsLocked = true` on the document (Requirement 4.6).
   */
  @IsObject()
  @IsOptional()
  measurements?: Record<string, number>;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  referenceImageUrls?: string[];

  @IsString()
  @IsOptional()
  notes?: string;

  /**
   * Presence of this field (even if value unchanged) triggers the price-lock
   * check when `priceLocked = true` (Requirement 4.6).
   */
  @IsArray()
  @IsOptional()
  lines?: unknown[];
}
