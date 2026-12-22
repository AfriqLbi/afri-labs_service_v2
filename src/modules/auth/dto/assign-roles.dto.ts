import { IsArray, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { RoleEntryDto } from './create-admin-user.dto';

export class AssignRolesDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RoleEntryDto)
  roles!: RoleEntryDto[];
}
