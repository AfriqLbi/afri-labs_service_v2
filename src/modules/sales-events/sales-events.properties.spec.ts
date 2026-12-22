/**
 * Property 6: Discount computation never produces a price below floorPrice.
 * Requirements: 5.6
 */
import * as fc from "fast-check";
import { DiscountCalculatorService } from "./discount-calculator.service";

const svc = new DiscountCalculatorService();

describe("Property 6: effectivePrice >= floorPrice always", () => {
  it("applyRules result is always >= floorPrice when floorPrice is set", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),    // basePrice
        fc.integer({ min: 0, max: 500_000 }),       // floorPrice
        fc.integer({ min: 1, max: 10 }),            // stackingCap
        fc.array(
          fc.record({
            type: fc.constantFrom("percent", "fixed", "special_price") as fc.Arbitrary<"percent" | "fixed" | "special_price">,
            value: fc.integer({ min: 0, max: 1_000_000 }),
          }),
          { minLength: 1, maxLength: 10 },
        ),
        (basePrice, floorPrice, stackingCap, rules) => {
          const result = svc.applyRules(basePrice, rules, floorPrice, stackingCap);
          return result >= floorPrice;
        },
      ),
      { numRuns: 300 },
    );
  });

  it("applyRules result is never negative", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 1, max: 10 }),
        fc.array(
          fc.record({
            type: fc.constant("percent") as fc.Arbitrary<"percent">,
            value: fc.integer({ min: 0, max: 1_000_000 }),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        (basePrice, stackingCap, rules) => {
          return svc.applyRules(basePrice, rules, null, stackingCap) >= 0;
        },
      ),
      { numRuns: 200 },
    );
  });
});
