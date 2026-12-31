import {
  IsString,
  IsNotEmpty,
  IsBoolean,
  IsOptional,
  IsIn,
  IsObject,
  IsEmail,
  Matches,
  Length,
} from "class-validator";

export class CreateStoreDto {
  @IsString() @IsNotEmpty() countryId!: string;

  /** Owning company; resolved from the body, X-Company-Id header, or the
   *  caller's JWT company scope when omitted (see the controller). */
  @IsOptional() @IsString() companyId?: string;

  @IsString() @IsNotEmpty() name!: string;

  /** Defaults to a code derived from the store name when omitted. */
  @IsOptional()
  @IsString()
  @Length(3, 5)
  @Matches(/^[A-Z0-9]+$/)
  code?: string;

  @IsOptional()
  @IsIn(["physical", "online", "warehouse", "pickup_point"])
  type?: "physical" | "online" | "warehouse" | "pickup_point";

  @IsOptional() @IsObject() address?: Record<string, unknown>;
  @IsOptional() @IsObject() settings?: Record<string, unknown>;
  @IsOptional() @IsBoolean() fulfillsFromPhysical?: boolean;

  /** Contact email for this store — used for order notifications. */
  @IsOptional() @IsEmail() notificationEmail?: string;

  /** Contact phone number for this store. */
  @IsOptional() @IsString() phone?: string;

  @IsOptional()
  @IsIn(["active", "paused", "archived"])
  status?: "active" | "paused" | "archived";
}
