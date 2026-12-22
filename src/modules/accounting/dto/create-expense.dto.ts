import {
  IsString,
  IsNotEmpty,
  IsInt,
  Min,
  IsOptional,
  IsMongoId,
} from "class-validator";

export class CreateExpenseDto {
  @IsMongoId()
  storeId!: string;

  @IsMongoId()
  countryId!: string;

  @IsString()
  @IsNotEmpty()
  category!: string;

  @IsInt()
  @Min(1)
  amount!: number;

  @IsString()
  @IsNotEmpty()
  currency!: string;

  @IsString()
  @IsOptional()
  supplier?: string;

  @IsString()
  @IsOptional()
  receiptUrl?: string;

  @IsString()
  @IsOptional()
  description?: string;
}
