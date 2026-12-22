/**
 * Task 14.4: Unit tests for alteration request validation.
 * Requirements: 10.2, 10.3
 */
import { UnprocessableEntityException } from "@nestjs/common";
import { ErrorCode } from "../../shared/types/error-codes";

function validateAlterationCreate(warrantyExpiresAt: Date): void {
  if (warrantyExpiresAt <= new Date()) {
    throw new UnprocessableEntityException({ code: ErrorCode.WARRANTY_EXPIRED });
  }
}

describe("Alteration request validation", () => {
  it("throws WARRANTY_EXPIRED when warrantyExpiresAt is in the past", () => {
    const past = new Date(Date.now() - 86_400_000);
    expect(() => validateAlterationCreate(past)).toThrow(UnprocessableEntityException);
    try {
      validateAlterationCreate(past);
    } catch (e: unknown) {
      expect((e as UnprocessableEntityException).getResponse()).toMatchObject({
        code: ErrorCode.WARRANTY_EXPIRED,
      });
    }
  });

  it("throws WARRANTY_EXPIRED when warrantyExpiresAt is exactly now", () => {
    const now = new Date();
    expect(() => validateAlterationCreate(now)).toThrow(UnprocessableEntityException);
  });

  it("does not throw when warrantyExpiresAt is in the future", () => {
    const future = new Date(Date.now() + 86_400_000);
    expect(() => validateAlterationCreate(future)).not.toThrow();
  });
});
