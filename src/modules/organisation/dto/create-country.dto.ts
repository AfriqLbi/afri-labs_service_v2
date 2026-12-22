import { IsString, IsNotEmpty, IsBoolean, IsNumber, IsOptional, IsArray, Length } from 'class-validator';

export class CreateCountryDto {
  @IsString() @IsNotEmpty() companyId!: string;
  @IsString() @IsNotEmpty() name!: string;
  @IsString() @Length(2, 2) isoCode!: string;
  @IsString() @IsNotEmpty() currency!: string;
  @IsNumber() minorUnit!: number;
  @IsString() @IsNotEmpty() timeZone!: string;
  @IsString() @IsNotEmpty() language!: string;
  @IsOptional() @IsArray() gatewayPriority?: string[];
  @IsOptional() @IsBoolean() guestCheckoutEnabled?: boolean;
  @IsNumber() returnWindowDays!: number;
  @IsOptional() @IsBoolean() marketingConsentRequired?: boolean;
}
