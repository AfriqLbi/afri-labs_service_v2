import {
  IsIn,
  IsInt,
  IsOptional,
  IsPositive,
  Min,
} from "class-validator";
import { POS_PAYMENT_METHOD_VALUES } from "../../orders/schemas/order.schema";

/**
 * PosPaymentDto — immediate payment record for a walk-in POS order
 * (Requirement 8.2 / Task 12.2).
 *
 * `paidAmount` is only meaningful (and only required) for cash payments,
 * where the service validates `paidAmount >= total` and computes
 * `changeGiven = paidAmount - total` exactly (Requirement 8.4).
 */
export class PosPaymentDto {
  @IsIn(POS_PAYMENT_METHOD_VALUES as unknown as string[])
  method!: "cash" | "card_terminal" | "bank_transfer";

  @IsInt()
  @Min(0)
  @IsOptional()
  paidAmount?: number;

  /** Optional reconciliation reference (e.g. terminal receipt id). */
  @IsOptional()
  @IsPositive()
  reference?: string | null;
}
