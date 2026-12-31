import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsArray,
  IsBoolean,
  IsNumber,
  IsObject,
} from "class-validator";

export class CreateStoreProductDto {
  @IsString()
  @IsNotEmpty()
  masterProductId!: string;

  @IsString()
  @IsNotEmpty()
  storeId!: string;

  @IsString()
  @IsNotEmpty()
  countryId!: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  images?: string[];

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsNumber()
  position?: number;

  @IsOptional()
  @IsString()
  slug?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}
