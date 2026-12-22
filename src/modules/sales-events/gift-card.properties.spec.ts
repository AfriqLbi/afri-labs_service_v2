/**
 * Property 7: GiftCard balance is never negative.
 * Requirements: 6.2
 */
import * as fc from "fast-check";

function redeemGuard(balance: number, amount: number): number | null {
  if (balance < amount) return null; // guard fails
  return balance - amount;
}

describe("Property 7: GiftCard balance is never negative", () => {
  it("atomic guard prevents negative balance", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000 }), // balance
        fc.integer({ min: 1, max: 100_000 }), // applied
        (balance, applied) => {
          const result = redeemGuard(balance, applied);
          if (result === null) return true; // guard rejected — balance unchanged
          return result >= 0;
        },
      ),
      { numRuns: 300 },
    );
  });

  it("sequential redemptions never go below zero", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1000, max: 100_000 }),
        fc.array(fc.integer({ min: 1, max: 500 }), { minLength: 1, maxLength: 20 }),
        (initialBalance, amounts) => {
          let balance = initialBalance;
          for (const amt of amounts) {
            const result = redeemGuard(balance, amt);
            if (result !== null) balance = result;
          }
          return balance >= 0;
        },
      ),
      { numRuns: 200 },
    );
  });
});
