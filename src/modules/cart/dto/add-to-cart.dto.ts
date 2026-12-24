import { IsMongoId, IsInt, Min, IsNotEmpty, IsString } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class AddToCartDto {
  @ApiProperty({ description: "Store ID this cart belongs to" })
  @IsMongoId()
  storeId!: string;

  @ApiProperty({ description: "Country ID" })
  @IsMongoId()
  countryId!: string;

  @ApiProperty({ description: "Variant ObjectId to add" })
  @IsMongoId()
  variantId!: string;

  @ApiProperty({ description: "StoreProduct ObjectId" })
  @IsMongoId()
  storeProductId!: string;

  @ApiProperty({ description: "Number of units (≥ 1)", minimum: 1 })
  @IsInt()
  @Min(1)
  qty!: number;

  @ApiPropertyOptional({ description: "Guest session ID (UUID) — omit for authenticated customers" })
  @IsString()
  @IsNotEmpty()
  sessionId?: string;
}
