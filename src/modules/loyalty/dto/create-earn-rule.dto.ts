import {
  IsString,
  IsIn,
  IsOptional,
  IsNumber,
  IsBoolean,
  IsMongoId,
} from "class-validator";

export class CreateEarnRuleDto {
  @IsMongoId()
  @IsOptional()
  storeId?: string;

  @IsMongoId()
  @IsOptional()
  countryId?: string;

  @IsString()
  @IsIn(["order_placed", "referral_completed"])
  triggerEvent!: "order_placed" | "referral_completed";

  @IsNumber()
  @IsOptional()
  pointsPerMinorUnit?: number | null;

  @IsNumber()
  @IsOptional()
  fixedPoints?: number | null;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}
