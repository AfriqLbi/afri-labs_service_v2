import {
  IsString,
  IsOptional,
  IsIn,
  Length,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { SupplierAddressDto } from './create-supplier.dto';

/**
 * UpdateSupplierDto — PATCH /api/v1/suppliers/:id
 *
 * Requirement 3.3: super_admin may update any field, including deactivating
 * a supplier by setting status = inactive. No field is required — partial
 * updates are supported.
 */
export class UpdateSupplierDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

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
  @IsOptional()
  @IsString()
  @Length(2, 2)
  countryCode?: string;

  /** ISO 4217 currency code. */
  @IsOptional()
  @IsString()
  @MaxLength(10)
  currency?: string;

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
