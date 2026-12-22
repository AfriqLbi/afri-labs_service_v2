import {
  IsBoolean,
  IsEmail,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

/**
 * CreateOrderGiftDto — optional gift decoration on CreateOrderDto
 * (Phase 2 / Requirement 10.1, Task 15.1).
 *
 * Validation mirrors the Order schema's embedded `gift` sub-document:
 * `recipientEmail` must be a valid email, `message` is capped at 500
 * characters, and `deliveryCountryId` (when present) must be a Mongo id.
 */
export class CreateOrderGiftDto {
  @IsString()
  recipientName!: string;

  @IsEmail()
  recipientEmail!: string;

  @IsString()
  @MaxLength(500)
  @IsOptional()
  message?: string | null;

  /** Defaults to true — recipients never see prices unless explicitly allowed. */
  @IsBoolean()
  @IsOptional()
  hidePrices?: boolean;

  /** Delivery country for zone matching when it differs from the order's. */
  @IsMongoId()
  @IsOptional()
  deliveryCountryId?: string | null;
}
