import { IsString, IsNotEmpty, IsBoolean, IsOptional, IsIn, Matches, Length } from 'class-validator';

export class CreateStoreDto {
  @IsString() @IsNotEmpty() countryId!: string;
  @IsString() @IsNotEmpty() companyId!: string;
  @IsString() @IsNotEmpty() name!: string;
  @IsString() @Length(3, 5) @Matches(/^[A-Z0-9]+$/) code!: string;
  @IsIn(['physical', 'online', 'warehouse', 'pickup_point']) type!: string;
  @IsOptional() address?: Record<string, unknown>;
  @IsOptional() settings?: Record<string, unknown>;
  @IsOptional() @IsBoolean() fulfillsFromPhysical?: boolean;
}
