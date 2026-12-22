/**
 * Inventory Schema Unit Tests
 *
 * Covers schema-level guarantees for Task 17.1:
 *  - Required fields, enums, and append-only timestamps behaviour
 *  - Compound / unique index declarations (Requirements 19.4, 20.4, 38.2)
 *  - StockLevel `available` virtual: computed at read time, never persisted
 *    (Requirement 20.2 / Property 27)
 *
 * Validates: Requirements 19.1, 19.4, 20.1, 20.4, 21.3, 38.1, 38.2
 */

import mongoose, { Schema } from "mongoose";
import fc from "fast-check";
import {
  StockMovementSchema,
  STOCK_MOVEMENT_TYPE_VALUES,
} from "./stock-movement.schema";
import { StockLevelSchema, StockLevel } from "./stock-level.schema";
import {
  ReservationSchema,
  RESERVATION_STATUS_VALUES,
} from "./reservation.schema";
import { CounterSchema } from "./counter.schema";

type IndexDef = [Record<string, number>, Record<string, unknown>];

function indexesOf(schema: Schema): IndexDef[] {
  // schema.indexes() returns [object, options] tuples plus @Prop(index:true)
  // single-field entries; normalise keys with prefix stripping for inspecting.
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

describe("Inventory schemas (Task 17.1)", () => {
  describe("StockMovement", () => {
    it("is append-only: timestamps disabled and no updatedAt path", () => {
      expect(StockMovementSchema.options.timestamps).toBeFalsy();
      expect(StockMovementSchema.path("updatedAt")).toBeUndefined();
      expect(StockMovementSchema.path("createdAt")).toBeDefined();
    });

    it("defines every field from Requirement 19.1", () => {
      for (const p of [
        "storeId",
        "countryId",
        "variantId",
        "type",
        "qty",
        "unitCost",
        "reference",
        "referenceId",
        "notes",
        "createdAt",
      ]) {
        expect(StockMovementSchema.path(p)).toBeDefined();
      }
      expect(StockMovementSchema.path("qty")).toMatchObject({
        options: expect.objectContaining({ min: 1 }),
      });
      expect([...STOCK_MOVEMENT_TYPE_VALUES]).toEqual(
        expect.arrayContaining(["receive", "sale", "reservation_release"]),
      );
    });

    it("declares the required indexes (Requirement 19.4, 38.2)", () => {
      expect(
        hasIndex(StockMovementSchema, {
          storeId: 1,
          variantId: 1,
          createdAt: 1,
        }),
      ).toBe(true);
      expect(hasIndex(StockMovementSchema, { referenceId: 1 })).toBe(true);
      expect(hasIndex(StockMovementSchema, { storeId: 1 })).toBe(true);
      expect(hasIndex(StockMovementSchema, { countryId: 1 })).toBe(true);
    });
  });

  describe("StockLevel", () => {
    it("defines the summary fields from Requirement 20.1", () => {
      for (const p of [
        "storeId",
        "countryId",
        "variantId",
        "onHand",
        "reserved",
        "inTransit",
        "averageCost",
        "lowStockThreshold",
        "updatedAt",
      ]) {
        expect(StockLevelSchema.path(p)).toBeDefined();
      }
      expect(StockLevelSchema.path("createdAt")).toBeUndefined();
    });

    it("enforces unique { storeId, variantId } and lookup indexes (Req 20.4, 38.2)", () => {
      expect(
        hasIndex(
          StockLevelSchema,
          { storeId: 1, variantId: 1 },
          { unique: true },
        ),
      ).toBe(true);
      expect(hasIndex(StockLevelSchema, { storeId: 1 })).toBe(true);
      expect(hasIndex(StockLevelSchema, { countryId: 1 })).toBe(true);
    });

    it("exposes `available` only as a virtual — never as a persisted path (Property 27)", () => {
      expect(
        (StockLevelSchema.virtuals as Record<string, unknown>).available,
      ).toBeDefined();
      expect(StockLevelSchema.path("available")).toBeUndefined();
      expect(StockLevelSchema.pathType("available")).toBe("virtual");
    });

    it("computes available = onHand - reserved for arbitrary levels (Req 20.2)", () => {
      const ModelName = `StockLevelSpec_${Date.now()}_${Math.floor(
        Math.random() * 1e6,
      )}`;
      const StockLevelModel = mongoose.model(ModelName, StockLevelSchema);

      fc.assert(
        fc.property(fc.nat(100000), fc.nat(100000), (onHand, reserved) => {
          const doc = new StockLevelModel({ onHand, reserved });
          expect(doc.available).toBe(onHand - reserved);
          // Serialised raw document must not carry a persisted `available`.
          expect(doc.toObject()).not.toHaveProperty("available");
        }),
        { numRuns: 100 },
      );
    });

    it("class getter mirrors the schema virtual", () => {
      const level = Object.create(StockLevel.prototype) as StockLevel;
      level.onHand = 10;
      level.reserved = 4;
      expect(level.available).toBe(6);
    });
  });

  describe("Reservation", () => {
    it("defines the fields and status enum from Requirement 21.3", () => {
      for (const p of [
        "storeId",
        "countryId",
        "variantId",
        "orderId",
        "qty",
        "expiresAt",
        "status",
        "createdAt",
        "updatedAt",
      ]) {
        expect(ReservationSchema.path(p)).toBeDefined();
      }
      expect(ReservationSchema.path("status")).toMatchObject({
        options: expect.objectContaining({
          enum: RESERVATION_STATUS_VALUES as unknown as string[],
          default: "active",
        }),
      });
    });

    it("declares the sweeper and scope indexes (Req 21.5, 38.2)", () => {
      expect(hasIndex(ReservationSchema, { status: 1, expiresAt: 1 })).toBe(
        true,
      );
      expect(hasIndex(ReservationSchema, { storeId: 1 })).toBe(true);
      expect(hasIndex(ReservationSchema, { variantId: 1 })).toBe(true);
      expect(hasIndex(ReservationSchema, { orderId: 1 })).toBe(true);
      expect(hasIndex(ReservationSchema, { expiresAt: 1 })).toBe(true);
      expect(hasIndex(ReservationSchema, { countryId: 1 })).toBe(true);
    });
  });

  describe("Counter", () => {
    it("stores storeId / date / seq with a unique { storeId, date } index (Req 24.2)", () => {
      for (const p of ["storeId", "date", "seq"]) {
        expect(CounterSchema.path(p)).toBeDefined();
      }
      expect(
        hasIndex(CounterSchema, { storeId: 1, date: 1 }, { unique: true }),
      ).toBe(true);
    });
  });
});
