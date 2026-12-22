import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import { RESOLVED_AS_VALUES } from "../schemas/return-request.schema";

/**
 * ResolveReturnDto — PATCH /api/v1/returns/:id/resolve payload (Task 13.4).
 *
 * `resolvedAs` drives the resolution side effects: `refund` initiates a
 * gateway refund for the returned lines' snapshot value (Requirement 9.5),
 * and the per-line `conditionOnReceipt` values recorded at inspection drive
 * the stock mutations (Requirements 9.6, 9.7 / Property 10).
 */
export class ResolveReturnDto {
  @IsIn(RESOLVED_AS_VALUES as unknown as string[])
  resolvedAs!: "refund" | "exchange" | "store_credit" | "repair" | "reject";

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  staffNotes?: string | null;
}
