import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";

import { RETURN_LINE_CONDITION_VALUES } from "../schemas/return-request.schema";

/** Per-line inspection outcome recorded by staff (Requirement 9.4). */
export class InspectReturnLineDto {
  @IsMongoId()
  orderLineVariantId!: string;

  @IsIn(RETURN_LINE_CONDITION_VALUES as unknown as string[])
  conditionOnReceipt!: "resaleable" | "damaged" | "missing_parts";
}

/**
 * InspectReturnDto — PATCH /api/v1/returns/:id/inspect payload (Task 13.3).
 *
 * Every return line must receive a `conditionOnReceipt` value; the service
 * rejects the request with HTTP 422 VALIDATION_ERROR when any line is left
 * uninspected before transitioning the return to `inspected`.
 */
export class InspectReturnDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => InspectReturnLineDto)
  lines!: InspectReturnLineDto[];

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  staffNotes?: string | null;
}
