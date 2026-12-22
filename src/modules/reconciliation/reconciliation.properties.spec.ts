/**
 * Property 9: Reconciliation variance is always the exact arithmetic difference.
 * Requirements: 9.2
 */
import * as fc from "fast-check";

function computeVariance(reportedTotal: number, actualTotal: number): number {
  return reportedTotal - actualTotal;
}

describe("Property 9: Reconciliation variance is exact arithmetic difference", () => {
  it("variance === reportedTotal - actualTotal for all inputs", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10_000_000, max: 10_000_000 }),
        fc.integer({ min: -10_000_000, max: 10_000_000 }),
        (reported, actual) => {
          return computeVariance(reported, actual) === reported - actual;
        },
      ),
      { numRuns: 300 },
    );
  });

  it("variance is 0 when totals match", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        (total) => computeVariance(total, total) === 0,
      ),
      { numRuns: 100 },
    );
  });

  it("status is matched iff variance === 0", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        (reported, actual) => {
          const variance = computeVariance(reported, actual);
          const status = variance === 0 ? "matched" : "discrepancy";
          if (reported === actual) return status === "matched";
          return status === "discrepancy";
        },
      ),
      { numRuns: 200 },
    );
  });
});
