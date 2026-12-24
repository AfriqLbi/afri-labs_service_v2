import { IsString, IsOptional, MinLength } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

export class UpdateProfileDto {
  @ApiPropertyOptional({ description: "New first name" })
  @IsOptional()
  @IsString()
  firstName?: string;

  @ApiPropertyOptional({ description: "New last name" })
  @IsOptional()
  @IsString()
  lastName?: string;

  /** Required when newPassword is supplied. */
  @ApiPropertyOptional({ description: "Current password — required to change password" })
  @IsOptional()
  @IsString()
  currentPassword?: string;

  @ApiPropertyOptional({ description: "New password (min 8 chars)" })
  @IsOptional()
  @IsString()
  @MinLength(8)
  newPassword?: string;
}
