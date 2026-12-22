import {
  IsString,
  IsNotEmpty,
  Matches,
  IsOptional,
  IsMongoId,
} from "class-validator";

export class CreateAccountingPeriodDto {
  /** Period in 'YYYY-MM' format */
  @IsString()
  @Matches(/^\d{4}-\d{2}$/, { message: "period must be in YYYY-MM format" })
  period!: string;

  @IsMongoId()
  @IsOptional()
  storeId?: string;

  @IsMongoId()
  @IsOptional()
  countryId?: string;
}
