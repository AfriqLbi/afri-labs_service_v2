import {
  IsEmail,
  IsString,
  IsNotEmpty,
  MinLength,
  IsArray,
  IsOptional,
  ValidateNested,
  IsEnum,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ROLE_VALUES, SCOPE_TYPE_VALUES, RoleValue, ScopeTypeValue } from '../schemas/user.schema';

export class RoleEntryDto {
  @IsEnum(ROLE_VALUES)
  role!: RoleValue;

  @IsEnum(SCOPE_TYPE_VALUES)
  scopeType!: ScopeTypeValue;

  @IsString()
  @IsOptional()
  scopeId?: string;
}

export class CreateAdminUserDto {
  @IsEmail()
  email!: string;

  @IsString()
  @IsNotEmpty()
  firstName!: string;

  @IsString()
  @IsNotEmpty()
  lastName!: string;

  @IsString()
  @MinLength(8)
  password!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RoleEntryDto)
  @IsOptional()
  roles?: RoleEntryDto[];
}
