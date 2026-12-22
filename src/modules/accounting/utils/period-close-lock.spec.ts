/**
 * Property 13: Period-Close Lock
 * Feature: labi-backend-phase4
 *
 * For any AccountingPeriod with status = closed covering period YYYY-MM,
 * any attempt to create/mutate an Order, Payment, StockMovement, or Expense
 * whose effective date falls within that YYYY-MM period must be rejected
 * with HTTP 422 PERIOD_LOCKED. An open period passes through unchanged.
 *
 * Validates: Requirements 50.3, 50.4, 55.1, 55.2, 55.3
 */
import * as fc from "fast-check";
import { assertPeriodOpen } from "./period-close-lock";
import { ErrorCode } from "../../../shared/types/error-codes";

function makePeriodsModel(closedPeriods: string[]) {
  return {
    findOne: jest.fn().mockImplementation(({ period, status }) => {
      if (status === "closed" && closedPeriods.includes(period)) {
        return Promise.resolve({ period, status: "closed" });
      }
      return Promise.resolve(null);
    }),
  };
}

describe("assertPeriodOpen – Property 13: Period-Close Lock", () => {
  it("Property 13a: closed period throws HTTP 422 PERIOD_LOCKED", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2020, max: 2030 }),
        fc.integer({ min: 1, max: 12 }),
        async (year, month) => {
          const period = `${year}-${String(month).padStart(2, "0")}`;
          const model = makePeriodsModel([period]);

          // Date within that period
          const date = new Date(Date.UTC(year, month - 1, 15));

          let threw = false;
          try {
            await assertPeriodOpen(model as any, "storeA", "countryB", date);
          } catch (e: any) {
            threw = true;
            expect(e.getStatus()).toBe(422);
            expect(e.getResponse().code).toBe(ErrorCode.PERIOD_LOCKED);
          }
          expect(threw).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("Property 13b: open period (no closed match) passes through without throwing", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2020, max: 2030 }),
        fc.integer({ min: 1, max: 12 }),
        async (year, month) => {
          const model = makePeriodsModel([]); // no closed periods

          const date = new Date(Date.UTC(year, month - 1, 15));

          await expect(
            assertPeriodOpen(model as any, "storeA", "countryB", date),
          ).resolves.toBeUndefined();
        },
      ),
      { numRuns: 100 },
    );
  });

  it("Property 13c: different period from date never triggers the lock", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2020, max: 2025 }),
        fc.integer({ min: 1, max: 12 }),
        async (year, month) => {
          // Close previous month
          const prevMonth = month === 1 ? 12 : month - 1;
          const prevYear = month === 1 ? year - 1 : year;
          const closedPeriod = `${prevYear}-${String(prevMonth).padStart(2, "0")}`;
          const model = makePeriodsModel([closedPeriod]);

          // Date is in current month (not the closed previous month)
          const date = new Date(Date.UTC(year, month - 1, 1));

          await expect(
            assertPeriodOpen(model as any, "storeA", "countryB", date),
          ).resolves.toBeUndefined();
        },
      ),
      { numRuns: 100 },
    );
  });
});
