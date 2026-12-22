/**
 * Payment Schema Unit Tests
 *
 * Covers schema-level guarantees for Task 23.1:
 *  - All fields from the Payment schema (orderId, storeId, countryId,
 *    provider, reference, amountMinorUnits, currency, status,
 *    idempotencyKey, webhookEvents, refunds, timestamps)
 *  - Unique indexes on reference and idempotencyKey (duplicate deliveries
 *    are absorbed at the database level)
 *  - Append-only webhookEvents array and embedded refunds[] sub-documents
 *  - storeId / countryId / orderId lookup indexes and the
 *    { status, createdAt } compound index
 *  - amountMinorUnits stored as a non-negative integer minor-unit amount
 *
 * Validates: Requirements 29.1, 29.2, 38.1, 38.2
 */

import { Schema } from "mongoose";
import {
  PaymentSchema,
  PAYMENT_PROVIDER_VALUES,
  PAYMENT_STATUS_VALUES,
} from "./payment.schema";

type IndexDef = [Record<string, number>, Record<string, unknown>];

function indexesOf(schema: Schema): IndexDef[] {
  return schema.indexes() as IndexDef[];
}

function hasIndex(
  schema: Schema,
  fields: Record<string, number>,
  opts: Record<string, unknown> = {},
): boolean {
  return indexesOf(schema).some(
    ([f, o]) =>
      JSON.stringify(f) === JSON.stringify(fields) &&
      Object.entries(opts).every(([k, v]) => o[k] === v),
  );
}

/** Resolve a path's default value, invoking factory functions if needed. */
function resolveDefault(pathOptions: Record<string, unknown>): unknown {
  const d = pathOptions.default;
  return typeof d === "function" ? (d as () => unknown)() : d;
}

describe("Payment schema (Task 23.1)", () => {
  it("defines every required path (Requirement 29.1)", () => {
    for (const p of [
      "orderId",
      "storeId",
      "countryId",
      "provider",
      "reference",
      "amountMinorUnits",
      "currency",
      "status",
      "idempotencyKey",
      "webhookEvents",
      "refunds",
      "createdAt",
      "updatedAt",
    ]) {
      expect(PaymentSchema.path(p)).toBeDefined();
    }
    expect(PaymentSchema.options.timestamps).toBe(true);
  });

  it("restricts provider to the supported gateway enum", () => {
    const providerPath = PaymentSchema.path("provider");
    expect(providerPath).toMatchObject({
      options: expect.objectContaining({
        enum: expect.anything(),
      }),
    });
    expect([...providerPath.options.enum]).toEqual([
      ...PAYMENT_PROVIDER_VALUES,
    ]);
    expect([...providerPath.options.enum]).toEqual([
      "paystack",
      "flutterwave",
      "stripe",
    ]);
  });

  it("status enum covers all Payment statuses and defaults to 'initiated'", () => {
    const statusPath = PaymentSchema.path("status");
    const enumValues = [...statusPath.options.enum];
    for (const value of PAYMENT_STATUS_VALUES) {
      expect(enumValues).toContain(value);
    }
    expect(enumValues).not.toContain("totally_unknown_status");
    expect(statusPath.options.default).toBe("initiated");
  });

  it("reference and idempotencyKey carry unique indexes (Requirement 29.2)", () => {
    expect(PaymentSchema.path("reference").options.unique).toBe(true);
    expect(PaymentSchema.path("idempotencyKey").options.unique).toBe(true);
    expect(hasIndex(PaymentSchema, { reference: 1 }, { unique: true })).toBe(
      true,
    );
    expect(
      hasIndex(PaymentSchema, { idempotencyKey: 1 }, { unique: true }),
    ).toBe(true);
  });

  it("webhookEvents is an append-only array defaulting to empty", () => {
    const webhookPath = PaymentSchema.path(
      "webhookEvents",
    ) as unknown as Record<string, unknown> & { constructor: unknown };
    expect(webhookPath).toBeInstanceOf(Schema.Types.Array);
    expect(resolveDefault(PaymentSchema.path("webhookEvents").options)).toEqual(
      [],
    );
  });

  it("refunds is an array defaulting to empty with the full sub-document shape", () => {
    const refundsPath = PaymentSchema.path("refunds") as unknown as {
      schema: Schema;
    } & Schema.Types.DocumentArray;
    expect(refundsPath).toBeInstanceOf(Schema.Types.DocumentArray);
    expect(resolveDefault(PaymentSchema.path("refunds").options)).toEqual([]);

    const sub = refundsPath.schema;
    for (const p of [
      "refundReference",
      "amountMinorUnits",
      "status",
      "refundedAt",
    ]) {
      expect(sub.path(p)).toBeDefined();
    }
    expect(sub.path("amountMinorUnits").options.min).toBe(0);
    expect(sub.path("refundReference").options.required).toBe(true);
    expect(sub.path("amountMinorUnits").options.required).toBe(true);
    expect(sub.path("status").options.required).toBe(true);
    expect(sub.path("refundedAt").options.required).toBe(true);
  });

  it("indexes orderId / storeId / countryId for scope lookups (Req 38.1, 38.2)", () => {
    expect(hasIndex(PaymentSchema, { orderId: 1 })).toBe(true);
    expect(hasIndex(PaymentSchema, { storeId: 1 })).toBe(true);
    expect(hasIndex(PaymentSchema, { countryId: 1 })).toBe(true);
  });

  it("declares the { status, createdAt } compound index (Requirement 38.2)", () => {
    expect(hasIndex(PaymentSchema, { status: 1, createdAt: 1 })).toBe(true);
  });

  it("stores amountMinorUnits as a non-negative integer minor-unit amount", () => {
    expect(PaymentSchema.path("amountMinorUnits").options.min).toBe(0);
    expect(PaymentSchema.path("amountMinorUnits").options.required).toBe(true);
  });

  it("maps to the payments collection", () => {
    expect(PaymentSchema.options.collection).toBe("payments");
  });
});
