import {
  IsMongoId,
  IsString,
  IsNotEmpty,
  IsOptional,
  IsDateString,
  IsObject,
  IsArray,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { ALTERATION_STATUS_VALUES } from "../schemas/alteration-request.schema";

export class CreateAlterationDto {
  @ApiProperty() @IsMongoId() orderId!: string;
  @ApiProperty() @IsMongoId() storeId!: string;
  @ApiProperty() @IsMongoId() countryId!: string;
  @ApiProperty() @IsMongoId() customerId!: string;

  @ApiProperty({ description: "Order line reference being altered" })
  @IsString() @IsNotEmpty() lineRef!: string;

  @ApiProperty({ description: "What the alteration involves" })
  @IsString() @IsNotEmpty() description!: string;

  @ApiProperty({ description: "Warranty expiry (ISO date-time)" })
  @IsDateString() warrantyExpiresAt!: string;

  @ApiPropertyOptional({
    description: "Measurement map, e.g. { chest_cm: 92 }",
    example: { chest_cm: 92 },
  })
  @IsOptional() @IsObject() measurements?: Record<string, number>;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional() @IsArray() @IsString({ each: true }) referenceImageUrls?: string[];

  @ApiPropertyOptional() @IsOptional() @IsString() notes?: string;
}

export class AssignAlterationDto {
  @ApiProperty({ description: "Staff user taking the alteration" })
  @IsMongoId() staffId!: string;
}

export class UpdateAlterationStatusDto {
  @ApiProperty({ enum: ALTERATION_STATUS_VALUES })
  @IsString()
  @IsNotEmpty()
  status!: "in_progress" | "completed" | "rejected";
}
