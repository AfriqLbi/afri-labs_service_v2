import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsArray,
  IsEnum,
} from "class-validator";

export type StockMode = "ready_stock" | "made_to_order" | "hybrid";

export class UpdateMasterProductDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  companyId?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  categories?: string[];

  @IsOptional()
  @IsEnum(["men", "women", "unisex"])
  /** Explicit null clears the master's gender (class-validator skips null via IsOptional). */
  gender?: string | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsEnum(["ready_stock", "made_to_order", "hybrid"])
  stockMode?: StockMode;
}
