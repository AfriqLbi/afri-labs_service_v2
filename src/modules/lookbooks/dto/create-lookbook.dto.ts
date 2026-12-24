import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsArray,
  IsEnum,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { LOOKBOOK_STATUS_VALUES } from "../schemas/lookbook.schema";

export class CreateLookbookDto {
  @ApiProperty({ description: "Company ID (ObjectId)" })
  @IsString()
  @IsNotEmpty()
  companyId!: string;

  @ApiProperty({ description: "Country ID (ObjectId) this lookbook belongs to" })
  @IsString()
  @IsNotEmpty()
  countryId!: string;

  @ApiProperty({ description: "Lookbook title" })
  @IsString()
  @IsNotEmpty()
  title!: string;

  @ApiPropertyOptional({ description: "Editorial description" })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ description: "Cover image Cloudinary public ID or URL" })
  @IsOptional()
  @IsString()
  coverImageUrl?: string;

  @ApiPropertyOptional({
    description: "Ordered list of StoreProduct ObjectIds",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  productIds?: string[];

  @ApiPropertyOptional({
    description: "Initial status",
    enum: LOOKBOOK_STATUS_VALUES,
    default: "draft",
  })
  @IsOptional()
  @IsEnum(LOOKBOOK_STATUS_VALUES)
  status?: "draft" | "published" | "archived";
}
