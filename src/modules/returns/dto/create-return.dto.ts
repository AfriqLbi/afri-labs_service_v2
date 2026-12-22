import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";

import { REQUESTED_RESOLUTION_VALUES } from "../schemas/return-request.schema";

/** One line of a return request (Requirement 9.1). */
export class CreateReturnLineDto {
  /** Variant reference of the Order line being returned. */
  @IsMongoId()
  orderLineVariantId!: string;

  @IsInt()
  @Min(1)
  qty!: number;

  @IsString()
  @MaxLength(500)
  reason!: string;
}

/**
 * CreateReturnDto — POST /api/v1/returns payload (Task 13.3).
 *
 * `orderId` identifies the delivered Order being claimed against; the
 * service derives storeId / countryId / customerId from that Order and runs
 * the full eligibility validation (Requirement 9.2) before persisting.
 */
export class CreateReturnDto {
  @IsMongoId()
  orderId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateReturnLineDto)
  lines!: CreateReturnLineDto[];

  @IsIn(REQUESTED_RESOLUTION_VALUES as unknown as string[])
  requestedResolution!: "refund" | "exchange" | "store_credit" | "repair";

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  staffNotes?: string | null;
}
