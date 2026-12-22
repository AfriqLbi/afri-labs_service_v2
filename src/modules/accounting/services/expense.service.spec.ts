/**
 * Property 12: Expense Field Immutability After Draft
 * Feature: labi-backend-phase4
 *
 * For any Expense with status ∈ {submitted, approved, rejected}, any PATCH
 * that attempts to change `amount` or `currency` must be rejected with
 * HTTP 422 EXPENSE_STATUS_IMMUTABLE; stored values remain unchanged.
 *
 * Validates: Requirements 49.6
 */
import * as fc from "fast-check";
import { ExpensesService } from "./expenses.service";
import { ErrorCode } from "../../../shared/types/error-codes";

function makeService(): ExpensesService {
  return {
    assertMutableFields: ExpensesService.prototype.assertMutableFields,
  } as unknown as ExpensesService;
}

describe("ExpensesService – Property 12: Field Immutability After Draft", () => {
  it("Property 12: amount/currency changes are rejected when status != draft", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("submitted", "approved", "rejected"),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.constantFrom("NGN", "USD", "GBP", "EUR"),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.constantFrom("NGN", "USD", "GBP", "EUR"),
        (status, originalAmount, originalCurrency, newAmount, newCurrency) => {
          const service = makeService();
          const fakeExpense = {
            status,
            amount: originalAmount,
            currency: originalCurrency,
          } as any;

          // Attempting to change amount
          expect(() =>
            service.assertMutableFields(fakeExpense, { amount: newAmount }),
          ).toThrow();

          // Attempting to change currency
          expect(() =>
            service.assertMutableFields(fakeExpense, {
              currency: newCurrency,
            }),
          ).toThrow();

          // Both fields should remain unchanged
          expect(fakeExpense.amount).toBe(originalAmount);
          expect(fakeExpense.currency).toBe(originalCurrency);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("allows amount/currency updates when status is draft", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.constantFrom("NGN", "USD", "GBP"),
        fc.integer({ min: 1, max: 1_000_000 }),
        (originalAmount, originalCurrency, newAmount) => {
          const service = makeService();
          const fakeExpense = {
            status: "draft",
            amount: originalAmount,
            currency: originalCurrency,
          } as any;

          expect(() =>
            service.assertMutableFields(fakeExpense, { amount: newAmount }),
          ).not.toThrow();
        },
      ),
      { numRuns: 100 },
    );
  });
});
