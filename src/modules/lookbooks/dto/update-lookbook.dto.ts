import {
  IsString,
  IsOptional,
  IsArray,
  IsEnum,
} from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";
import { LOOKBOOK_STATUS_VALUES } from "../schemas/lookbook.schema";

export class UpdateLookbookDto {
  @ApiPropertyOptional({ description: "Lookbook title" })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiPropertyOptional({ description: "Editorial description" })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ description: "Cover image Cloudinary public ID or URL" })
  @IsOptional()
  @IsString()
  coverImageUrl?: string;

  @ApiPropertyOptional({
    description: "Updated ordered list of StoreProduct ObjectIds",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  productIds?: string[];

  @ApiPropertyOptional({
    description: "Status transition",
    enum: LOOKBOOK_STATUS_VALUES,
  })
  @IsOptional()
  @IsEnum(LOOKBOOK_STATUS_VALUES)
  status?: "draft" | "published" | "archived";
}
