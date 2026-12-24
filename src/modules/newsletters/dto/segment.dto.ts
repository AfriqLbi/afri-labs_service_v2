import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsMongoId,
  IsArray,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";
import { PartialType } from "@nestjs/mapped-types";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class SegmentFilterRuleDto {
  @ApiProperty({ description: "Document field to filter on, e.g. 'storeId'" })
  @IsString() @IsNotEmpty() field!: string;

  @ApiProperty({ description: "Comparison operator, e.g. 'eq'" })
  @IsString() @IsNotEmpty() operator!: string;

  @ApiProperty({ description: "Comparison value" })
  value!: unknown;
}

export class CreateSegmentDto {
  @ApiProperty({ description: "Segment name" })
  @IsString() @IsNotEmpty() name!: string;

  @ApiPropertyOptional({
    description: "Owning company; defaults to the caller's scope",
  })
  @IsOptional() @IsMongoId() companyId?: string;

  @ApiPropertyOptional({ description: "Free-form description" })
  @IsOptional() @IsString() description?: string;

  @ApiPropertyOptional({ type: [SegmentFilterRuleDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SegmentFilterRuleDto)
  filters?: SegmentFilterRuleDto[];
}

export class UpdateSegmentDto extends PartialType(CreateSegmentDto) {}
