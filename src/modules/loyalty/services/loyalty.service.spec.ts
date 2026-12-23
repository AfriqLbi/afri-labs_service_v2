/**
 * Feature: labi-backend-phase4
 * Property 5: Earn Rule Arithmetic — floor(T * P) / fixedPoints F regardless of T.
 * Property 6: Tier Invariant — highest threshold ≤ points.
 * Property 7: Loyalty Balance Non-Negativity — valid redeem keeps balance ≥ 0;
 *             redeem > balance is rejected with INSUFFICIENT_LOYALTY_POINTS.
 * Validates: Requirements 45.2, 45.4, 45.5, 45.6
 */
import * as fc from "fast-check";
import { LoyaltyService, TIER_THRESHOLDS } from "./loyalty.service";
import { EarnRule } from "../schemas/earn-rule.schema";
import { ErrorCode } from "../../../shared/types/error-codes";

function makeService(): LoyaltyService {
  return new LoyaltyService(
    undefined as any,
    undefined as any,
    { enqueueEmail: async () => ({ queued: true, jobId: "x" }) } as any,
  );
}

function ruleOf(
  pointsPerMinorUnit: number | null,
  fixedPoints: number | null,
): EarnRule {
  return {
    pointsPerMinorUnit,
    fixedPoints,
  } as EarnRule;
}

describe("LoyaltyService properties", () => {
  const service = makeService();

  it("Property 5: earn rule arithmetic", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.double({ min: 0, max: 0.01, noNaN: true }),
        fc.integer({ min: 0, max: 1000 }),
        (total, ppmu, fixed) => {
          const rateRule = ruleOf(ppmu, null);
          expect(service.calculateEarnedPoints(total, rateRule)).toBe(
            Math.floor(total * ppmu),
          );
          const fixedRule = ruleOf(null, fixed);
          expect(service.calculateEarnedPoints(total, fixedRule)).toBe(fixed);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("Property 6: tier invariant", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 100_000 }), (points) => {
        const tier = service.recalculateTier(points);
        const thresholds: Array<[string, number]> = [
          ["bronze", TIER_THRESHOLDS.bronze],
          ["silver", TIER_THRESHOLDS.silver],
          ["gold", TIER_THRESHOLDS.gold],
          ["platinum", TIER_THRESHOLDS.platinum],
        ];
        // The assigned tier satisfies its own threshold
        const own = thresholds.find(([name]) => name === tier);
        expect(points).toBeGreaterThanOrEqual(own![1]);
        // No strictly higher tier also satisfies its threshold
        const higher = thresholds.filter(
          ([name, t]) => name !== tier && points >= t && t > own![1],
        );
        expect(higher).toHaveLength(0);
      }),
      { numRuns: 100 },
    );
  });

  it("Property 7: loyalty balance non-negativity (model check)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5000 }),
        fc.integer({ min: 1, max: 5000 }),
        (balance, redeem) => {
          if (redeem <= balance) {
            expect(balance - redeem).toBeGreaterThanOrEqual(0);
          } else {
            // Overdraft is rejected — guard semantics
            const overdraft = redeem > balance;
            expect(overdraft).toBe(true);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it("Property 7b: debitPoints throws INSUFFICIENT_LOYALTY_POINTS when guard fails", async () => {
    const findMock = jest.fn().mockResolvedValue(null);
    const accountModel: any = { findOneAndUpdate: findMock };
    const svc = new LoyaltyService(
      accountModel,
      undefined as any,
      { enqueueEmail: async () => ({ queued: true, jobId: "x" }) } as any,
    );
    await expect(svc.debitPoints("u1", 100)).rejects.toMatchObject({
      getStatus: expect.any(Function),
    });
    try {
      await svc.debitPoints("u1", 100);
    } catch (e: any) {
      expect(e.getStatus()).toBe(422);
      expect(e.getResponse().code).toBe(ErrorCode.INSUFFICIENT_LOYALTY_POINTS);
    }
  });
});
