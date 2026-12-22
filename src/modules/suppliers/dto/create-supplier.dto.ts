import {
  IsString,
  IsOptional,
  IsIn,
  Length,
  MaxLength,
  IsNotEmpty,
  ValidateNested,
  IsMongoId,
} from 'class-validator';
import { Type } from 'class-transformer';

/** Embedded address DTO. */
export class SupplierAddressDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  line1?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  line2?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  state?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  postalCode?: string;
}

/**
 * CreateSupplierDto — POST /api/v1/suppliers
 *
 * Requirements 3.1, 3.2: super_admin or country_manager may create a supplier;
 * countryCode must be a 2-letter ISO 3166-1 alpha-2 code.
 */
export class CreateSupplierDto {
  @IsMongoId()
  companyId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  contactName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  contactEmail?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  contactPhone?: string | null;

  /** ISO 3166-1 alpha-2 (exactly 2 upper-case letters). */
  @IsString()
  @Length(2, 2)
  countryCode!: string;

  /** ISO 4217 currency code. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(10)
  currency!: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => SupplierAddressDto)
  address?: SupplierAddressDto;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  taxId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;

  @IsOptional()
  @IsIn(['active', 'inactive'])
  status?: string;
}
