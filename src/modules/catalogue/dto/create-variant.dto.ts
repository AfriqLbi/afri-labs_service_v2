import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsBoolean,
  IsObject,
  IsInt,
  IsNumber,
  Min,
} from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

export class CreateVariantDto {
  @IsString()
  @IsNotEmpty()
  storeProductId!: string;

  @IsString()
  @IsNotEmpty()
  storeId!: string;

  @IsString()
  @IsNotEmpty()
  sku!: string;

  @IsOptional()
  @IsObject()
  attributes?: Record<string, string>;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  // ─── Stock seeding (optional at variant creation time) ───────────────────

  /**
   * Initial on-hand stock quantity for this variant in this store.
   * When provided, a StockLevel row is created atomically alongside the variant.
   * Omit or set to 0 to create the variant with no stock (stock can be received
   * later via POST /stores/:storeId/stock-movements).
   */
  @ApiPropertyOptional({
    description: "Initial stock quantity for this size/variant",
    example: 10,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  initialStock?: number;

  /**
   * countryId is required when initialStock > 0 so the StockLevel row
   * carries the correct storeId/countryId index (Requirement 38.1).
   */
  @ApiPropertyOptional({
    description:
      "Country the store belongs to (required when initialStock is set)",
  })
  @IsOptional()
  @IsString()
  countryId?: string;

  // ─── Price seeding (optional at variant creation time) ───────────────────

  /**
   * Initial selling price in minor currency units (e.g. kobo, cents).
   * When provided alongside initialCurrency, a StockItemPrice record is
   * created atomically so the variant is immediately sellable.
   */
  @ApiPropertyOptional({
    description:
      "Initial price in minor currency units (e.g. 4500000 = ₦45,000)",
    example: 4500000,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  initialPrice?: number;

  @ApiPropertyOptional({
    description: "ISO 4217 currency code for the initial price",
    example: "NGN",
  })
  @IsOptional()
  @IsString()
  initialCurrency?: string;

  // ─── Preorder settings ───────────────────────────────────────────────────

  /**
   * When true, customers can place orders even when stock is zero.
   * The storefront shows "Preorder" instead of "Out of stock".
   */
  /**
   * Variant weight in grams. Used for weight-based shipping fee calculation.
   */
  @ApiPropertyOptional({
    description: "Weight of this variant in grams",
    example: 500,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  weightGrams?: number;

  @ApiPropertyOptional({
    description: "Allow preorders when out of stock",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  preorderEnabled?: boolean;

  /**
   * Estimated fulfilment lead time in calendar days shown on the preorder
   * confirmation screen. Only meaningful when preorderEnabled is true.
   */
  @ApiPropertyOptional({
    description: "Preorder lead time in days",
    example: 14,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  preorderLeadDays?: number;
}
