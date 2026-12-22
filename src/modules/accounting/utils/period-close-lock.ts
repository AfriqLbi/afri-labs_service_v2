import { HttpException, HttpStatus } from "@nestjs/common";
import { Model } from "mongoose";
import { AccountingPeriod } from "../schemas/accounting-period.schema";
import { ErrorCode } from "../../../shared/types/error-codes";

/**
 * assertPeriodOpen – throws HTTP 422 PERIOD_LOCKED if a closed
 * AccountingPeriod exists that covers the provided date and scope.
 *
 * Algorithm 4 from design.md:
 *   period = format(date, 'YYYY-MM')
 *   match = AccountingPeriod.findOne({
 *     period, status: 'closed',
 *     $or: [{ storeId: S }, { countryId: C }]
 *   })
 *   if match: throw 422 PERIOD_LOCKED
 *
 * Requirements: 50.3, 50.4, 55.1, 55.2, 55.3
 */
export async function assertPeriodOpen(
  periodsModel: Model<AccountingPeriod>,
  storeId: string | null,
  countryId: string | null,
  date: Date,
): Promise<void> {
  const period = formatYYYYMM(date);

  const orClauses: Record<string, unknown>[] = [];
  if (storeId) orClauses.push({ storeId });
  if (countryId) orClauses.push({ countryId });

  if (orClauses.length === 0) {
    // No scope to check – pass through
    return;
  }

  const match = await periodsModel.findOne({
    period,
    status: "closed",
    $or: orClauses,
  });

  if (match) {
    throw new HttpException(
      {
        code: ErrorCode.PERIOD_LOCKED,
        message: `Accounting period ${period} is closed. No mutations allowed.`,
      },
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
}

/** Formats a Date as 'YYYY-MM' (e.g. '2024-03'). */
function formatYYYYMM(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}
