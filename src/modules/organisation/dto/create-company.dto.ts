import { IsString, IsNotEmpty, IsOptional, IsUrl, Matches } from 'class-validator';

export class CreateCompanyDto {
  @IsString() @IsNotEmpty() name!: string;
  @IsString() @IsNotEmpty() @Matches(/^[a-z0-9-]+$/) slug!: string;
  @IsString() @IsNotEmpty() baseCurrency!: string;
  @IsOptional() @IsUrl() logoUrl?: string;
}
