import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsMongoId,
  IsDateString,
} from "class-validator";
import { PartialType } from "@nestjs/mapped-types";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class CreateCampaignDto {
  @ApiProperty({ description: "Internal campaign name" })
  @IsString() @IsNotEmpty() name!: string;

  @ApiProperty({ description: "Email subject line" })
  @IsString() @IsNotEmpty() subject!: string;

  @ApiProperty({ description: "Rendered HTML body" })
  @IsString() @IsNotEmpty() htmlBody!: string;

  @ApiProperty({ description: "Notification template type key" })
  @IsString() @IsNotEmpty() templateType!: string;

  @ApiPropertyOptional({ description: "Target segment" })
  @IsOptional() @IsMongoId() segmentId?: string | null;

  @ApiPropertyOptional({ description: "Restrict to one store" })
  @IsOptional() @IsMongoId() storeId?: string | null;

  @ApiPropertyOptional({ description: "Restrict to one country" })
  @IsOptional() @IsMongoId() countryId?: string | null;

  @ApiPropertyOptional({
    description: "Owning company; defaults to the caller's scope",
  })
  @IsOptional() @IsMongoId() companyId?: string;
}

export class UpdateCampaignDto extends PartialType(CreateCampaignDto) {}

export class ScheduleCampaignDto {
  @ApiProperty({ description: "Send-at timestamp (ISO date-time, future)" })
  @IsDateString() scheduledAt!: string;
}
