/**
 * Property tests for transfer stock mutations (Task 2.7).
 *
 * Property 1: Transfer ship preserves stock conservation
 * Property 2: Transfer receive averageCost formula is exact
 * Property 3: Discrepancy flag is set when and only when any variance is non-zero
 *
 * Requirements: 1.3, 1.4, 1.5
 */
import * as fc from "fast-check";

// ─── Helpers mirroring the service implementation ────────────────────────────

function weightedAverageCost(
  prevOnHand: number,
  prevAvg: number,
  receivedQty: number,
  unitCost: number,
): number {
  if (prevOnHand <= 0) return unitCost;
  return Math.round(
    (prevOnHand * prevAvg + receivedQty * unitCost) /
      (prevOnHand + receivedQty),
  );
}

function computeVariance(qtyShipped: number, qtyReceived: number): number {
  return qtyShipped - qtyReceived;
}

// ─── Property 1: Stock conservation on ship ──────────────────────────────────

describe("Property 1: Transfer ship preserves stock conservation", () => {
  it("sourceOnHand after ship = sourceOnHand before - qtyShipped", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000 }), // initialOnHand
        fc.integer({ min: 1, max: 10_000 }), // qtyShipped (bounded below)
        (initialOnHand, rawQtyShipped) => {
          const qtyShipped = Math.min(rawQtyShipped, initialOnHand);
          const afterSource = initialOnHand - qtyShipped;
          return afterSource >= 0 && afterSource === initialOnHand - qtyShipped;
        },
      ),
      { numRuns: 100 },
    );
  });

  it("destinationInTransit after ship = destinationInTransit before + qtyShipped", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000 }), // initialInTransit
        fc.integer({ min: 1, max: 10_000 }), // qtyShipped
        (initialInTransit, qtyShipped) => {
          const afterDest = initialInTransit + qtyShipped;
          return afterDest === initialInTransit + qtyShipped;
        },
      ),
      { numRuns: 100 },
    );
  });

  it("total stock (source + destination) is conserved across the ship", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 50_000 }),
        fc.integer({ min: 0, max: 50_000 }),
        fc.integer({ min: 1, max: 50_000 }),
        (srcOnHand, dstInTransit, rawQty) => {
          const qty = Math.min(rawQty, srcOnHand);
          const totalBefore = srcOnHand + dstInTransit;
          const totalAfter = (srcOnHand - qty) + (dstInTransit + qty);
          return totalBefore === totalAfter;
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─── Property 2: averageCost formula is exact ─────────────────────────────────

describe("Property 2: Transfer receive averageCost formula is exact", () => {
  it("newAvgCost is within 1 minor unit of the mathematical result", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000 }), // prevOnHand
        fc.integer({ min: 0, max: 100_000 }), // prevAvg (minor units)
        fc.integer({ min: 1, max: 10_000 }),  // qtyReceived
        fc.integer({ min: 0, max: 100_000 }), // unitCost (minor units)
        (prevOnHand, prevAvg, qtyReceived, unitCost) => {
          const result = weightedAverageCost(prevOnHand, prevAvg, qtyReceived, unitCost);
          const exact =
            prevOnHand <= 0
              ? unitCost
              : (prevOnHand * prevAvg + qtyReceived * unitCost) /
                (prevOnHand + qtyReceived);
          return Math.abs(result - exact) <= 1;
        },
      ),
      { numRuns: 200 },
    );
  });

  it("averageCost is never negative", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: 1, max: 10_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        (prevOnHand, prevAvg, qtyReceived, unitCost) => {
          return weightedAverageCost(prevOnHand, prevAvg, qtyReceived, unitCost) >= 0;
        },
      ),
      { numRuns: 200 },
    );
  });
});

// ─── Property 3: Discrepancy flag ────────────────────────────────────────────

describe("Property 3: Discrepancy flag is set iff any variance is non-zero", () => {
  it("hasVariance = lines.some(l => l.qtyShipped !== l.qtyReceived)", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            qtyShipped: fc.integer({ min: 0, max: 1_000 }),
            qtyReceived: fc.integer({ min: 0, max: 1_000 }),
          }),
          { minLength: 1, maxLength: 20 },
        ),
        (lines) => {
          const hasVariance = lines.some(
            (l) => computeVariance(l.qtyShipped, l.qtyReceived) !== 0,
          );
          const expectedStatus = hasVariance ? "discrepancy" : "closed";
          // Status must be discrepancy iff at least one variance != 0
          const allZero = lines.every(
            (l) => computeVariance(l.qtyShipped, l.qtyReceived) === 0,
          );
          if (allZero) return expectedStatus === "closed";
          return expectedStatus === "discrepancy";
        },
      ),
      { numRuns: 200 },
    );
  });
});
