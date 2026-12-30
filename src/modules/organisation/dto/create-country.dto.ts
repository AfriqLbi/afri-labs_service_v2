import {
  IsString,
  IsNotEmpty,
  IsBoolean,
  IsNumber,
  IsOptional,
  IsArray,
  IsIn,
  IsObject,
  Length,
} from "class-validator";

export class CreateCountryDto {
  /** Owning company; resolved from the body, X-Company-Id header, or the
   *  caller's JWT company scope when omitted (see the controller). */
  @IsOptional() @IsString() companyId?: string;

  @IsString() @IsNotEmpty() name!: string;
  @IsString() @Length(2, 2) isoCode!: string;
  @IsString() @IsNotEmpty() currency!: string;

  @IsOptional() @IsNumber() minorUnit?: number;

  @IsString() @IsNotEmpty() timeZone!: string;
  @IsString() @IsNotEmpty() language!: string;

  @IsOptional() @IsArray() gatewayPriority?: string[];
  @IsOptional() @IsBoolean() guestCheckoutEnabled?: boolean;

  @IsOptional() @IsNumber() returnWindowDays?: number;
  @IsOptional() @IsBoolean() marketingConsentRequired?: boolean;

  @IsOptional() @IsObject() featureFlags?: Record<string, boolean>;

  @IsOptional()
  @IsIn(["active", "paused", "archived"])
  status?: "active" | "paused" | "archived";
}
