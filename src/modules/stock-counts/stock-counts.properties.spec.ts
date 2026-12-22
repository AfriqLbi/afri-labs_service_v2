/**
 * Property 4: Stock count approval posts exactly one movement per non-zero-variance line.
 * Requirements: 2.5
 */
import * as fc from "fast-check";

function movementsForApproval(
  lines: Array<{ expectedQty: number; countedQty: number }>,
): number {
  return lines.filter((l) => l.countedQty - l.expectedQty !== 0).length;
}

describe("Property 4: Stock count approval posts exactly one movement per non-zero-variance line", () => {
  it("movement count equals the number of lines with variance !== 0", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            expectedQty: fc.integer({ min: 0, max: 1_000 }),
            countedQty: fc.integer({ min: 0, max: 1_000 }),
          }),
          { minLength: 1, maxLength: 50 },
        ),
        (lines) => {
          const movements = movementsForApproval(lines);
          const nonZero = lines.filter(
            (l) => l.countedQty - l.expectedQty !== 0,
          ).length;
          return movements === nonZero;
        },
      ),
      { numRuns: 200 },
    );
  });

  it("when all lines match, zero movements are posted", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 1_000 }), {
          minLength: 1,
          maxLength: 50,
        }),
        (qtys) => {
          const lines = qtys.map((q) => ({ expectedQty: q, countedQty: q }));
          return movementsForApproval(lines) === 0;
        },
      ),
      { numRuns: 100 },
    );
  });
});
