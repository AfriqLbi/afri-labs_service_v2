import {
  IsString,
  IsNotEmpty,
  IsObject,
  IsArray,
  IsOptional,
  IsNumber,
  ValidateNested,
  Min,
  Max,
} from "class-validator";
import { Type } from "class-transformer";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/**
 * One measurement entry — matches the storefront's MeasurementField shape
 * (`src/lib/api.ts`), so the client can post its array verbatim.
 */
export class MeasurementFieldDto {
  @ApiProperty({ description: "Field key, e.g. bust, waist, hips" })
  @IsString()
  @IsNotEmpty()
  key!: string;

  @ApiProperty({ description: "Human-readable label, e.g. Bust / Chest" })
  @IsString()
  @IsNotEmpty()
  label!: string;

  /** Value in centimetres. 1–400 cm (mirrors storefront validation). */
  @ApiProperty({
    description: "Value in centimetres (1–400)",
    minimum: 1,
    maximum: 400,
  })
  @IsNumber()
  @Min(1)
  @Max(400)
  value!: number;
}

export class UpsertMeasurementProfileDto {
  @ApiProperty({ description: "Country ID (ObjectId) this profile applies to" })
  @IsString()
  @IsNotEmpty()
  countryId!: string;

  /** Optional display label, e.g. "My Wedding Gown Profile". */
  @ApiPropertyOptional({
    description: "Optional display label for this profile",
  })
  @IsOptional()
  @IsString()
  garmentLabel?: string;

  /** Optional garment type discriminator, e.g. dress, suit, trousers. */
  @ApiPropertyOptional({
    description: "Garment type, e.g. dress, suit, trousers",
  })
  @IsOptional()
  @IsString()
  garmentType?: string;

  /** Optional free-form notes. */
  @ApiPropertyOptional({ description: "Optional notes" })
  @IsOptional()
  @IsString()
  notes?: string;

  /**
   * Preferred shape: array of { key, label, value } — matches the storefront.
   * A plain Record<string, number> is also accepted for backward compatibility
   * with the earlier map-based API.
   */
  @ApiProperty({
    description:
      "Measurements. Preferred: array of { key, label, value }. A plain Record<string, number> is also accepted.",
    example: [
      { key: "bust", label: "Bust / Chest", value: 92 },
      { key: "waist", label: "Waist", value: 76 },
    ],
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MeasurementFieldDto)
  fields!: MeasurementFieldDto[];

  /** Legacy map form (backward compatibility). Ignored when `fields` is set. */
  @ApiPropertyOptional({
    description:
      "Legacy map form — Record<string, number>. Ignored when fields is present.",
  })
  @IsOptional()
  @IsObject()
  measurements?: Record<string, number>;
}
