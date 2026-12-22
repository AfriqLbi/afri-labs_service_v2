/**
 * Property Tests — PosService (Task 12.4).
 *
 * Property 8: POS Stock Commit Is Atomic and Creates No Reservations
 *   For any valid POS order with arbitrary lines, after a successful
 *   createPosOrder() call: (a) each line's StockLevel.onHand is decremented
 *   by exactly line.qty via a guarded $expr conditional update executed on
 *   the transaction session; (b) no Reservation document is created — the
 *   service has no Reservation dependency and every order line carries
 *   reservationId = null; (c) a `sale` StockMovement is written per line on
 *   the same session.
 *
 * Property 9: Cash Change Is the Exact Arithmetic Difference
 *   For any POS cash payment where paidAmount >= total, the changeGiven
 *   persisted on the Order's posPayment sub-document equals exactly
 *   paidAmount - total.
 *
 * Validates: Requirements 8.3, 8.4
 */

import "reflect-metadata";
import fc from "fast-check";
import {
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { Types } from "mongoose";

import { PosService } from "./pos.service";
import { CreatePosOrderDto } from "./dto/create-pos-order.dto";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { ReservationService } from "../inventory/reservation.service";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function oid(): Types.ObjectId {
  return new Types.ObjectId();
}

function oidStr(): string {
  return new Types.ObjectId().toHexString();
}

const storeId = oidStr();
const countryId = oidStr();

const ctx: ScopeContext = {
  userId: oidStr(),
  companyId: oidStr(),
  countryIds: [],
  storeIds: [storeId],
  roles: ["store_staff"],
};

interface Captured {
  createdOrder: Record<string, unknown> | null;
  stockUpdates: Array<{ filter: unknown; update: unknown; options: unknown }>;
  movements: Array<Record<string, unknown>>;
  refunded: boolean;
}

function makeHarness(opts: {
  price: number;
  storeType: string;
  posEnabled: boolean;
  onHand: number;
}) {
  const captured: Captured = {
    createdOrder: null,
    stockUpdates: [],
    movements: [],
    refunded: false,
  };

  const storeModel = {
    findById: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        _id: oid(),
        type: opts.storeType,
        code: "POS",
        countryId: oid(),
      }),
    }),
  };

  const countryModel = {
    findById: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        _id: oid(),
        currency: "NGN",
        returnWindowDays: 7,
        featureFlags: { posEnabled: opts.posEnabled },
      }),
    }),
  };

  const variantModel = {
    findById: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue({ sku: "SKU-1", attributes: {} }),
    }),
  };

  const storeProductModel = {
    findById: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue({ name: "Walk-in item" }),
    }),
  };

  const userModel = {
    findById: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue({ email: "staff@example.com" }),
    }),
  };

  const priceResolutionService = {
    resolveWithCountry: jest.fn().mockResolvedValue({
      price: opts.price,
      currency: "NGN",
    }),
  };

  const orderNumberService = {
    generateOrderNumber: jest.fn().mockResolvedValue("POS-1"),
  };

  const auditService = { enqueue: jest.fn() };
  const notificationsQueue = { add: jest.fn().mockResolvedValue(undefined) };

  const orderModel = {
    create: jest.fn().mockImplementation((docs: Record<string, unknown>[]) => {
      captured.createdOrder = { ...docs[0], _id: oid() };
      return Promise.resolve([captured.createdOrder]);
    }),
    find: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
    findById: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
  };

  const stockLevelModel = {
    db: {
      startSession: jest.fn().mockResolvedValue({
        withTransaction: jest
          .fn()
          .mockImplementation((fn: () => Promise<unknown>) => fn()),
        endSession: jest.fn().mockResolvedValue(undefined),
      }),
    },
    findOneAndUpdate: jest
      .fn()
      .mockImplementation(
        (filter: unknown, update: unknown, options: unknown) => {
          captured.stockUpdates.push({ filter, update, options });
          // Simulate the $expr guard outcome: availability holds while the
          // tracked onHand budget is not exhausted by prior decrements.
          const $inc = (update as { $inc?: Record<string, number> }).$inc;
          const qty = $inc && $inc.onHand ? -($inc.onHand as number) : 0;
          opts.onHand -= qty;
          if (opts.onHand < 0) {
            return { exec: jest.fn().mockResolvedValue(null) };
          }
          return { exec: jest.fn().mockResolvedValue({ onHand: opts.onHand }) };
        },
      ),
  };

  const stockMovementModel = {
    create: jest
      .fn()
      .mockImplementation((docs: Array<Record<string, unknown>>) => {
        captured.movements.push(...docs);
        return Promise.resolve(docs.map((d) => ({ ...d, _id: oid() })));
      }),
  };

  const service = new PosService(
    orderModel as never,
    {} as never,
    stockLevelModel as never,
    stockMovementModel as never,
    storeModel as never,
    countryModel as never,
    variantModel as never,
    storeProductModel as never,
    userModel as never,
    priceResolutionService as never,
    orderNumberService as never,
    auditService as never,
    notificationsQueue as never,
  );

  return { service, captured };
}

/** Distinct valid variant ids for a run of up to `count` lines. */
function variantIds(count: number): string[] {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) ids.push(oidStr());
  return ids;
}

function makeDto(
  ids: string[],
  qtys: number[],
  paidAmount: number,
): CreatePosOrderDto {
  return {
    storeId,
    countryId,
    lines: ids.map((variantId, i) => ({
      variantId,
      storeProductId: oidStr(),
      qty: qtys[i],
    })),
    posPayment: { method: "cash", paidAmount },
  } as unknown as CreatePosOrderDto;
}

// ─── Property 8: atomic stock commit, no reservations ───────────────────────

describe("Property 8: POS Stock Commit Is Atomic and Creates No Reservations — Validates: Requirement 8.3", () => {
  it("property: every line decrements onHand by exactly its qty under a $expr guard on the transaction session, writes one sale movement per line, and creates no reservations", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 5 }),
        fc.array(fc.integer({ min: 1, max: 5 }), {
          minLength: 5,
          maxLength: 5,
        }),
        fc.integer({ min: 100, max: 100_000 }),
        fc.integer({ min: 0, max: 50_000 }),
        async (lineCount, qtyPool, price, extra) => {
          const qtys = qtyPool.slice(0, lineCount);
          const ids = variantIds(lineCount);
          const totalQty = qtys.reduce((s, q) => s + q, 0);
          const total = price * totalQty;
          const paid = total + extra;

          const { service, captured } = makeHarness({
            price,
            storeType: "physical",
            posEnabled: true,
            onHand: 1_000_000,
          });

          await service.createPosOrder(makeDto(ids, qtys, paid), ctx);

          const order = captured.createdOrder as Record<string, unknown>;

          // (a) One guarded onHand decrement per line, session-bound.
          if (captured.stockUpdates.length !== lineCount) return false;

          for (let i = 0; i < lineCount; i++) {
            const { filter, update, options } = captured.stockUpdates[i];
            const f = filter as Record<string, unknown>;
            if (!f.$expr) return false;

            const u = update as { $inc?: Record<string, number> };
            const expectedDecrement = -qtys[i];
            if (u.$inc?.onHand !== expectedDecrement) return false;

            const o = options as { session?: unknown };
            if (!o.session) return false;
          }

          // (b) No reservation anywhere: lines carry reservationId = null
          // and the service's constructor never takes a Reservation
          // dependency.
          const lines = order.lines as Array<Record<string, unknown>>;
          if (lines.some((line) => line.reservationId !== null)) return false;

          const paramTypes: unknown[] =
            Reflect.getMetadata("design:paramtypes", PosService) ?? [];
          const dependsOnReservationService = paramTypes.some(
            (t) => t === ReservationService,
          );
          if (dependsOnReservationService) return false;

          // (c) One `sale` StockMovement per line, session-bound.
          if (captured.movements.length !== lineCount) return false;
          if (
            captured.movements.some(
              (m) => m.type !== "sale" || typeof m.referenceId !== "string",
            )
          ) {
            return false;
          }

          // Channel/status invariants (Requirement 8.3a/d).
          if (order.channel !== "pos") return false;
          if (order.status !== "confirmed") return false;

          return true;
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─── Property 9: cash change is the exact difference ────────────────────────

describe("Property 9: Cash Change Is the Exact Arithmetic Difference — Validates: Requirement 8.4", () => {
  it("property: for any paidAmount >= total, persisted changeGiven equals paidAmount - total exactly", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 3 }),
        fc.array(fc.integer({ min: 1, max: 4 }), {
          minLength: 3,
          maxLength: 3,
        }),
        fc.integer({ min: 100, max: 100_000 }),
        fc.integer({ min: 0, max: 500_000 }),
        async (lineCount, qtyPool, price, extra) => {
          const qtys = qtyPool.slice(0, lineCount);
          const ids = variantIds(lineCount);
          const total = price * qtys.reduce((s, q) => s + q, 0);
          const paid = total + extra;

          const { service, captured } = makeHarness({
            price,
            storeType: "physical",
            posEnabled: true,
            onHand: 1_000_000,
          });

          await service.createPosOrder(makeDto(ids, qtys, paid), ctx);

          const order = captured.createdOrder as Record<string, unknown>;
          const posPayment = order.posPayment as Record<string, number>;

          return posPayment.changeGiven === paid - total;
        },
      ),
      { numRuns: 100 },
    );
  });

  it("property: changeGiven is always a non-negative integer", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 3 }),
        fc.array(fc.integer({ min: 1, max: 4 }), {
          minLength: 3,
          maxLength: 3,
        }),
        fc.integer({ min: 100, max: 100_000 }),
        fc.integer({ min: 0, max: 500_000 }),
        async (lineCount, qtyPool, price, extra) => {
          const qtys = qtyPool.slice(0, lineCount);
          const ids = variantIds(lineCount);
          const total = price * qtys.reduce((s, q) => s + q, 0);

          const { service, captured } = makeHarness({
            price,
            storeType: "physical",
            posEnabled: true,
            onHand: 1_000_000,
          });

          await service.createPosOrder(makeDto(ids, qtys, total + extra), ctx);

          const posPayment = (captured.createdOrder as Record<string, unknown>)
            .posPayment as Record<string, number>;

          return (
            Number.isInteger(posPayment.changeGiven) &&
            posPayment.changeGiven >= 0
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─── Example-based pre-checks ───────────────────────────────────────────────

describe("PosService pre-checks (Requirement 8.1)", () => {
  const baseQty = [1];
  const baseIds = () => variantIds(1);

  it("rejects with POS_UNAVAILABLE when the store is not physical", async () => {
    const { service } = makeHarness({
      price: 1000,
      storeType: "online",
      posEnabled: true,
      onHand: 100,
    });

    await expect(
      service.createPosOrder(makeDto(baseIds(), baseQty, 10_000), ctx),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it("rejects with POS_UNAVAILABLE when the country flag is disabled", async () => {
    const { service } = makeHarness({
      price: 1000,
      storeType: "physical",
      posEnabled: false,
      onHand: 100,
    });

    await expect(
      service.createPosOrder(makeDto(baseIds(), baseQty, 10_000), ctx),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it("rejects with INSUFFICIENT_CASH when cash tendered is below the total", async () => {
    const { service } = makeHarness({
      price: 1000,
      storeType: "physical",
      posEnabled: true,
      onHand: 100,
    });

    await expect(
      service.createPosOrder(makeDto(baseIds(), baseQty, 999), ctx),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it("rejects with NotFoundException when the store does not exist", async () => {
    const { service } = makeHarness({
      price: 1000,
      storeType: "physical",
      posEnabled: true,
      onHand: 100,
    });

    // Construct a dedicated service whose store lookup misses.
    const storeModel = {
      findById: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    };
    const missing = new PosService(
      { create: jest.fn(), find: jest.fn(), findById: jest.fn() } as never,
      {} as never,
      { db: { startSession: jest.fn() } } as never,
      { create: jest.fn() } as never,
      storeModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { enqueue: jest.fn() } as never,
      { add: jest.fn() } as never,
    );

    await expect(
      missing.createPosOrder(makeDto(baseIds(), baseQty, 10_000), ctx),
    ).rejects.toThrow(NotFoundException);
  });
});
