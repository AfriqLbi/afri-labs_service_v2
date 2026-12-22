import {
  IsInt,
  Min,
  IsOptional,
  IsNumber,
  IsMongoId,
} from "class-validator";

export class RedeemPointsDto {
  @IsInt()
  @Min(1)
  points!: number;

  @IsNumber()
  redemptionRateMinorUnits!: number;

  @IsMongoId()
  @IsOptional()
  storeId?: string;

  @IsMongoId()
  @IsOptional()
  countryId?: string;
}
