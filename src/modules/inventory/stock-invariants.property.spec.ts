/**
 * Inventory Stock Invariant Property Tests (Task 17.3)
 *
 * Property 23: StockMovement Documents Are Immutable
 * Property 26: Average Cost Formula Is Correctly Applied
 * Property 27: Available Quantity Is Never Persisted
 *
 * Validates: Requirements 19.3, 20.2, 20.3
 *
 * Self-contained and deterministic: the Mongoose model/session layer is
 * mocked (same approach as inventory.service.spec.ts), so no live MongoDB
 * replica set or Redis is required. Schema-level persistence guarantees are
 * exercised against the real compiled Mongoose schemas.
 */

import "reflect-metadata";
import { Test, TestingModule } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { MethodNotAllowedException } from "@nestjs/common";
import mongoose from "mongoose";
import { Types } from "mongoose";
import fc from "fast-check";
import { InventoryService } from "./inventory.service";
import { InventoryController } from "./inventory.controller";
import {
  StockMovement,
  StockMovementSchema,
} from "./schemas/stock-movement.schema";
import { StockLevel, StockLevelSchema } from "./schemas/stock-level.schema";
import { Store } from "../organisation/schemas/store.schema";
import { ReceiveStockDto } from "./dto/receive-stock.dto";
import { AuditService } from "../../core/audit/audit.service";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { computeAverageCost } from "../../shared/utils/money";

// ─── Generators ──────────────────────────────────────────────────────────────

/** Arbitrary pre-receipt stock level state (Requirement 20.3 inputs). */
const onHandArb = fc.integer({ min: 0, max: 10_000 });
const averageCostArb = fc.integer({ min: 0, max: 1_000_000_000 });
const qtyArb = fc.integer({ min: 1, max: 1_000 });
const unitCostArb = fc.integer({ min: 0, max: 1_000_000_000 });

/** Receipts may omit the cost basis entirely (null-unitCost branch). */
const maybeUnitCostArb = fc.option(unitCostArb);

/** Any plausible movement identifier a client might target for mutation. */
const movementIdArb = fc.uuid();

/** Names a mutating service method for StockMovement must never have. */
const forbiddenMethodNameArb = fc.constantFrom(
  "updateStockMovement",
  "deleteStockMovement",
  "removeStockMovement",
  "patchStockMovement",
  "editStockMovement",
);

// ─── Fixture helpers ─────────────────────────────────────────────────────────

const mockStoreId = new Types.ObjectId().toHexString();
const mockVariantId = new Types.ObjectId().toHexString();
const mockCountryId = new Types.ObjectId();
const mockUserId = new Types.ObjectId().toHexString();
const mockMovementId = new Types.ObjectId();

function makeScopeContext(): ScopeContext {
  return {
    userId: mockUserId,
    companyId: new Types.ObjectId().toHexString(),
    countryIds: [],
    storeIds: [mockStoreId],
    roles: ["store_manager"],
  };
}

function makeStoreDoc() {
  return { _id: new Types.ObjectId(mockStoreId), countryId: mockCountryId };
}

function makeMovementDoc() {
  return {
    _id: mockMovementId,
    storeId: new Types.ObjectId(mockStoreId),
    countryId: mockCountryId,
    variantId: new Types.ObjectId(mockVariantId),
    type: "receive",
    qty: 1,
    unitCost: null,
    reference: "PO-1234",
    referenceId: "po-1234",
    createdAt: new Date(),
  };
}

function makeLevelDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    storeId: new Types.ObjectId(mockStoreId),
    variantId: new Types.ObjectId(mockVariantId),
    countryId: mockCountryId,
    onHand: 0,
    reserved: 0,
    inTransit: 0,
    averageCost: 0,
    ...overrides,
  };
}

/** Query mock for `.session(s).exec()` chains. */
function sessionExecChain(value: unknown) {
  return {
    session: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(value),
    }),
  };
}

type SessionMock = {
  withTransaction: jest.Mock;
  endSession: jest.Mock;
};

interface HarnessOverrides {
  levelDoc?: Record<string, unknown> | null;
}

function buildMocks(overrides: HarnessOverrides = {}) {
  const session: SessionMock = {
    withTransaction: jest.fn(async (fn: (s: SessionMock) => Promise<unknown>) =>
      fn(session),
    ),
    endSession: jest.fn().mockResolvedValue(undefined),
  };

  const stockMovementModel = {
    create: jest.fn().mockResolvedValue([makeMovementDoc()]),
  };

  const stockLevelModel = {
    db: { startSession: jest.fn().mockResolvedValue(session) },
    findOne: jest
      .fn()
      .mockReturnValue(sessionExecChain(overrides.levelDoc ?? null)),
    findOneAndUpdate: jest.fn().mockResolvedValue(makeLevelDoc()),
  };

  const storeModel = {
    findById: jest.fn().mockReturnValue(sessionExecChain(makeStoreDoc())),
  };

  const auditService = { enqueue: jest.fn() };

  return {
    session,
    stockMovementModel,
    stockLevelModel,
    storeModel,
    auditService,
  };
}

type Mocks = ReturnType<typeof buildMocks>;

async function buildModule(
  mocks: Mocks,
): Promise<{ service: InventoryService; controller: InventoryController }> {
  const module: TestingModule = await Test.createTestingModule({
    controllers: [InventoryController],
    providers: [
      InventoryService,
        { provide: getModelToken('AccountingPeriod'), useValue: { findOne: async () => null } },      {
        provide: getModelToken(StockMovement.name),
        useValue: mocks.stockMovementModel,
      },
      {
        provide: getModelToken(StockLevel.name),
        useValue: mocks.stockLevelModel,
      },
      { provide: getModelToken(Store.name), useValue: mocks.storeModel },
      { provide: AuditService, useValue: mocks.auditService },
    ],
  }).compile();

  return {
    service: module.get<InventoryService>(InventoryService),
    controller: module.get<InventoryController>(InventoryController),
  };
}

function makeDto(qty: number, unitCost: number | undefined): ReceiveStockDto {
  return {
    storeId: mockStoreId,
    variantId: mockVariantId,
    qty,
    unitCost,
    reference: "PO-1234",
    referenceId: "po-1234",
    notes: null,
  } as unknown as ReceiveStockDto;
}

/** True when `key` appears anywhere in a (possibly nested) plain object. */
function containsKeyDeep(value: unknown, key: string): boolean {
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((entry) => containsKeyDeep(entry, key));
  }
  const record = value as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(record, key)) return true;
  return Object.values(record).some((entry) => containsKeyDeep(entry, key));
}

/** The StockLevel update document passed to findOneAndUpdate by receiveStock(). */
function levelUpdateOf(mocks: Mocks): Record<string, unknown> {
  expect(mocks.stockLevelModel.findOneAndUpdate).toHaveBeenCalled();
  return mocks.stockLevelModel.findOneAndUpdate.mock.calls[0][1] as Record<
    string,
    unknown
  >;
}

// ─── Test suite ──────────────────────────────────────────────────────────────

describe("Inventory stock invariants (Task 17.3)", () => {
  describe("Property 23: StockMovement Documents Are Immutable", () => {
    it("property: PATCH and DELETE handlers reject any movement identifier with HTTP 405", async () => {
      const mocks = buildMocks();
      const { controller } = await buildModule(mocks);

      fc.assert(
        fc.property(movementIdArb, (_movementId) => {
          expect(() => controller.updateStockMovement()).toThrow(
            MethodNotAllowedException,
          );
          expect(() => controller.deleteStockMovement()).toThrow(
            MethodNotAllowedException,
          );
          try {
            controller.updateStockMovement();
          } catch (err) {
            expect((err as MethodNotAllowedException).getStatus()).toBe(405);
          }
          try {
            controller.deleteStockMovement();
          } catch (err) {
            expect((err as MethodNotAllowedException).getStatus()).toBe(405);
          }
        }),
      );

      // No ledger write may occur through a mutation attempt
      expect(mocks.stockMovementModel.create).not.toHaveBeenCalled();
    });

    it("property: InventoryService exposes no mutation method for StockMovement under any generated name", async () => {
      const mocks = buildMocks();
      const { service } = await buildModule(mocks);

      fc.assert(
        fc.property(forbiddenMethodNameArb, (methodName) => {
          const proto = InventoryService.prototype as unknown as Record<
            string,
            unknown
          >;
          expect(proto[methodName]).toBeUndefined();
          expect(
            (service as unknown as Record<string, unknown>)[methodName],
          ).toBeUndefined();
        }),
      );
    });

    it("property: the schema is append-only for arbitrary persisted documents — no updatedAt path, timestamps disabled", () => {
      fc.assert(
        fc.property(
          movementIdArb,
          fc.integer({ min: 0, max: 1000 }),
          (_id, _qty) => {
            expect(StockMovementSchema.options.timestamps).toBeFalsy();
            // No mutable timestamp path exists on the compiled schema
            expect(StockMovementSchema.path("updatedAt")).toBeUndefined();
            // createdAt is an explicit insert-time path only
            expect(StockMovementSchema.path("createdAt")).toBeDefined();
          },
        ),
        { numRuns: 25 },
      );
    });
  });

  // ──────────────────────────────────────────────────────────────────────────

  describe("Property 26: Average Cost Formula Is Correctly Applied", () => {
    it("property: computeAverageCost matches the weighted-average formula with integer rounding", () => {
      fc.assert(
        fc.property(
          onHandArb,
          averageCostArb,
          qtyArb,
          unitCostArb,
          (onHand, oldAvg, qty, unitCost) => {
            const result = computeAverageCost(onHand, oldAvg, qty, unitCost);
            const expected = Math.round(
              (onHand * oldAvg + qty * unitCost) / (onHand + qty),
            );
            expect(result).toBe(expected);
            expect(Number.isInteger(result)).toBe(true);
            expect(result).toBeGreaterThanOrEqual(0);
          },
        ),
      );
    });

    it("property: a first receipt (onHand = 0) prices the level at exactly the received unit cost", () => {
      fc.assert(
        fc.property(qtyArb, unitCostArb, (qty, unitCost) => {
          expect(computeAverageCost(0, 0, qty, unitCost)).toBe(unitCost);
        }),
      );
    });

    it("property: receiveStock() applies the formula's output to $set.averageCost for arbitrary receipts", async () => {
      await fc.assert(
        fc.asyncProperty(
          onHandArb,
          averageCostArb,
          qtyArb,
          unitCostArb,
          async (onHand, oldAvg, qty, unitCost) => {
            const level = makeLevelDoc({
              onHand,
              averageCost: oldAvg,
              reserved: 0,
            });
            const mocks = buildMocks({ levelDoc: level });
            const { service } = await buildModule(mocks);

            await service.receiveStock(
              makeDto(qty, unitCost),
              makeScopeContext(),
            );

            const update = levelUpdateOf(mocks);
            const expected = computeAverageCost(onHand, oldAvg, qty, unitCost);
            expect(
              (update["$set"] as Record<string, unknown>)["averageCost"],
            ).toBe(expected);
          },
        ),
        { numRuns: 40 },
      );
    });

    it("property: a receipt without a cost basis preserves the previous averageCost", async () => {
      await fc.assert(
        fc.asyncProperty(
          onHandArb,
          averageCostArb,
          qtyArb,
          async (onHand, oldAvg, qty) => {
            const level = makeLevelDoc({
              onHand,
              averageCost: oldAvg,
              reserved: 0,
            });
            const mocks = buildMocks({ levelDoc: level });
            const { service } = await buildModule(mocks);

            await service.receiveStock(
              makeDto(qty, undefined),
              makeScopeContext(),
            );

            const update = levelUpdateOf(mocks);
            expect(
              (update["$set"] as Record<string, unknown>)["averageCost"],
            ).toBe(oldAvg);
          },
        ),
        { numRuns: 30 },
      );
    });
  });

  // ──────────────────────────────────────────────────────────────────────────

  describe("Property 27: Available Quantity Is Never Persisted", () => {
    // One model registration reused across all property runs (Mongoose
    // forbids duplicate model names).
    const modelName = `StockLevelInvariantSpec_${Date.now()}_${Math.floor(
      Math.random() * 1e6,
    )}`;
    const StockLevelModel = mongoose.model(modelName, StockLevelSchema);

    it("property: `available` exists only as a virtual path and never appears in serialised documents", () => {
      expect(StockLevelSchema.path("available")).toBeUndefined();
      expect(StockLevelSchema.pathType("available")).toBe("virtual");

      fc.assert(
        fc.property(
          fc.integer({ min: 0, max: 100_000 }),
          fc.integer({ min: 0, max: 100_000 }),
          (onHand, reserved) => {
            const doc = new StockLevelModel({ onHand, reserved });
            // Read-time computation is correct
            expect(doc.available).toBe(onHand - reserved);
            // The raw persisted shape never carries an `available` field
            const raw = doc.toObject() as unknown as Record<string, unknown>;
            expect(Object.prototype.hasOwnProperty.call(raw, "available")).toBe(
              false,
            );
          },
        ),
        { numRuns: 100 },
      );
    });

    it("property: every write path exercised by receiveStock() touches only persisted fields — never `available`", async () => {
      await fc.assert(
        fc.asyncProperty(
          onHandArb,
          averageCostArb,
          qtyArb,
          maybeUnitCostArb,
          async (onHand, oldAvg, qty, maybeUnitCost) => {
            const level = makeLevelDoc({
              onHand,
              averageCost: oldAvg,
              reserved: 3,
            });
            const mocks = buildMocks({ levelDoc: level });
            const { service } = await buildModule(mocks);

            await service.receiveStock(
              makeDto(qty, maybeUnitCost ?? undefined),
              makeScopeContext(),
            );

            // StockLevel update document: no `available` key anywhere
            const update = levelUpdateOf(mocks);
            expect(containsKeyDeep(update, "available")).toBe(false);
            // Only onHand is incremented — reserved/available untouched
            expect(update["$inc"]).toEqual({ onHand: qty });

            // StockMovement insert document: no `available` key anywhere
            const createArgs = mocks.stockMovementModel.create.mock
              .calls[0] as unknown[];
            const [docs] = createArgs as [Array<Record<string, unknown>>];
            expect(containsKeyDeep(docs, "available")).toBe(false);
          },
        ),
        { numRuns: 30 },
      );
    });

    it("property: the class getter computes available = onHand - reserved for arbitrary levels", () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 0, max: 100_000 }),
          fc.integer({ min: 0, max: 100_000 }),
          (onHand, reserved) => {
            const level = Object.create(StockLevel.prototype) as StockLevel;
            level.onHand = onHand;
            level.reserved = reserved;
            expect(level.available).toBe(onHand - reserved);
          },
        ),
        { numRuns: 50 },
      );
    });
  });
});
