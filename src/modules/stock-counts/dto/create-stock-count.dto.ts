import {
  IsArray,
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";
import { STOCK_COUNT_SCOPE_VALUES } from "../schemas/stock-count.schema";

export class CycleFilterDto {
  @IsString()
  @IsOptional()
  categoryTag?: string | null;

  @IsArray()
  @IsMongoId({ each: true })
  @IsOptional()
  variantIds?: string[];
}

export class CreateStockCountDto {
  @IsMongoId()
  storeId!: string;

  @IsIn(STOCK_COUNT_SCOPE_VALUES as unknown as string[])
  scope!: string;

  @ValidateNested()
  @Type(() => CycleFilterDto)
  @IsOptional()
  cycleFilter?: CycleFilterDto | null;

  @IsString()
  @MaxLength(2000)
  @IsOptional()
  notes?: string | null;
}
