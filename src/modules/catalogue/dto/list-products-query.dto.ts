import {
  IsOptional,
  IsString,
  IsBoolean,
  IsInt,
  IsEnum,
  Min,
  Max,
} from "class-validator";
import { Transform, Type } from "class-transformer";
import { ApiPropertyOptional } from "@nestjs/swagger";

export class ListProductsQueryDto {
  @ApiPropertyOptional({
    description: "Text search on product name and description",
  })
  @IsOptional()
  @IsString()
  q?: string;

  @ApiPropertyOptional({ description: "Filter by isActive (default true)" })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === "false" || value === false) return false;
    if (value === "true" || value === true) return true;
    return true;
  })
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({
    description: "Filter by category (from linked MasterProduct)",
  })
  @IsOptional()
  @IsString()
  category?: string;

  @ApiPropertyOptional({ description: "Filter by gender (men|women|unisex)" })
  @IsOptional()
  @IsEnum(["men", "women", "unisex"])
  gender?: string;

  @ApiPropertyOptional({
    description: "Filter by the linked master product id",
  })
  @IsOptional()
  @IsString()
  masterProductId?: string;

  @ApiPropertyOptional({
    description: "Max results to return (1–100, default 20)",
    default: 20,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({
    description: "Number of results to skip (default 0)",
    default: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  skip?: number;
}
