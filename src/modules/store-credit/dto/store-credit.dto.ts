import {
  IsMongoId,
  IsString,
  IsNotEmpty,
  IsInt,
  IsOptional,
  Min,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/** Query/body scope for reading a customer's store-credit balance. */
export class StoreCreditScopeDto {
  @ApiProperty({ description: "Store ObjectId the balance is held in" })
  @IsMongoId()
  storeId!: string;

  @ApiProperty({ description: "Country ObjectId the balance is held in" })
  @IsMongoId()
  countryId!: string;
}

/** Manual credit issued by a manager. */
export class CreditStoreCreditDto {
  @ApiProperty() @IsMongoId() storeId!: string;
  @ApiProperty() @IsMongoId() countryId!: string;

  @ApiProperty({ description: "Amount in minor currency units", minimum: 1 })
  @IsInt()
  @Min(1)
  amount!: number;

  @ApiProperty({ description: "Human-readable reason, audited" })
  @IsString()
  @IsNotEmpty()
  reason!: string;
}

/** Redemption applied against an order. */
export class RedeemStoreCreditDto {
  @ApiProperty() @IsMongoId() storeId!: string;
  @ApiProperty() @IsMongoId() countryId!: string;

  @ApiProperty({ description: "Amount in minor currency units", minimum: 1 })
  @IsInt()
  @Min(1)
  amount!: number;

  @ApiProperty({ description: "Redemption reason" })
  @IsString()
  @IsNotEmpty()
  reason!: string;

  @ApiPropertyOptional({ description: "Order the redemption is applied to" })
  @IsOptional()
  @IsMongoId()
  orderId?: string | null;
}
