import { IsOptional, IsString, IsInt, IsEnum, Min, Max } from "class-validator";
import { Type } from "class-transformer";
import { ApiPropertyOptional } from "@nestjs/swagger";

export class ListMasterProductsQueryDto {
  @ApiPropertyOptional({
    description: "Case-insensitive search on master product name and description",
  })
  @IsOptional()
  @IsString()
  q?: string;

  @ApiPropertyOptional({
    description:
      "Filter by category (matches categories[] or the legacy category string)",
  })
  @IsOptional()
  @IsString()
  category?: string;

  @ApiPropertyOptional({ description: "Filter by gender (men|women|unisex)" })
  @IsOptional()
  @IsEnum(["men", "women", "unisex"])
  gender?: string;

  @ApiPropertyOptional({
    description: "Max results to return (1–1000, default 20)",
    default: 20,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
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
