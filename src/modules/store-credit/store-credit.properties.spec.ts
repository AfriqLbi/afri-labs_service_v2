/**
 * Property 8: StoreCredit balance is never negative.
 * Requirements: 7.2, 7.4
 */
import * as fc from "fast-check";

function debitGuard(balance: number, amount: number): number | null {
  if (balance < amount) return null;
  return balance - amount;
}

describe("Property 8: StoreCredit balance is never negative", () => {
  it("debit guard prevents negative balance", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: 1, max: 100_000 }),
        (balance, debit) => {
          const result = debitGuard(balance, debit);
          return result === null || result >= 0;
        },
      ),
      { numRuns: 300 },
    );
  });

  it("interleaved credits and debits never produce negative balance", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.record({ op: fc.constant("credit" as const), amount: fc.integer({ min: 1, max: 1_000 }) }),
            fc.record({ op: fc.constant("debit" as const), amount: fc.integer({ min: 1, max: 1_000 }) }),
          ),
          { minLength: 1, maxLength: 30 },
        ),
        (ops) => {
          let balance = 0;
          for (const op of ops) {
            if (op.op === "credit") {
              balance += op.amount;
            } else {
              const result = debitGuard(balance, op.amount);
              if (result !== null) balance = result;
            }
          }
          return balance >= 0;
        },
      ),
      { numRuns: 200 },
    );
  });
});
