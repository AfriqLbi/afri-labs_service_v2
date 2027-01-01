/**
 * Reservation Atomicity Property Tests (Task 18.4)
 *
 * Property 24: Stock Reservation Prevents Oversell
 * Property 25: Multi-Line Reservation Is Atomic
 * Property 28: Stock Commit Is Atomic With Order Confirmation
 *
 * Validates: Requirements 21.1, 21.2, 22.1
 *
 * Self-contained: Mongoose model/session layer and BullMQ queue are mocked
 * (same approach as reservation.service.spec.ts). No live MongoDB replica set
 * or Redis required.
 */

import { Test, TestingModule } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { getQueueToken } from "@nestjs/bullmq";
import { ConflictException } from "@nestjs/common";
import { Types } from "mongoose";
import fc from "fast-check";
import {
  ReservationService,
  RESERVATION_HOLD_MS,
  RELEASE_RESERVATION_JOB_NAME,
  SALE_MOVEMENT_REFERENCE,
  type ReservationLine,
} from "./reservation.service";
import { Reservation } from "./schemas/reservation.schema";
import { StockLevel } from "./schemas/stock-level.schema";
import { StockMovement } from "./schemas/stock-movement.schema";
import { Order } from "../orders/schemas/order.schema";
import { Store } from "../organisation/schemas/store.schema";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { ErrorCode } from "../../shared/types/error-codes";

// ─── Generators ───────────────────────────────────────────────────────────────

/** Generates valid hex ObjectId strings (24 hex chars). */
const hexIdArb = fc
  .array(fc.constantFrom(...("0123456789abcdef" as unknown as string[])), {
    minLength: 24,
    maxLength: 24,
  })
  .map((a: string[]) => a.join(""));

/** Generates a single valid reservation line. */
const lineArb = fc.record({
  storeId: hexIdArb,
  variantId: hexIdArb,
  qty: fc.integer({ min: 1, max: 10000 }),
});

/** Generates 1–5 reservation lines. */
const linesArb = fc.array(lineArb, { minLength: 1, maxLength: 5 });

/** Generates a quantity in the valid reservation range. */
const qtyArb = fc.integer({ min: 1, max: 10000 });

// ─── Fixture helpers ──────────────────────────────────────────────────────────

const fixedOrderId = new Types.ObjectId().toHexString();
const fixedCountryId = new Types.ObjectId();
const fixedOtherCountryId = new Types.ObjectId();

function makeStoreDoc(countryId: Types.ObjectId = fixedCountryId) {
  return { _id: new Types.ObjectId(), countryId };
}

function makeReservationDoc(
  storeId?: string,
  variantId?: string,
  qty?: number,
) {
  return {
    _id: new Types.ObjectId(),
    storeId: new Types.ObjectId(storeId ?? new Types.ObjectId().toHexString()),
    countryId: fixedCountryId,
    variantId: new Types.ObjectId(
      variantId ?? new Types.ObjectId().toHexString(),
    ),
    orderId: new Types.ObjectId(fixedOrderId),
    qty: qty ?? 1,
    expiresAt: new Date(Date.now() + RESERVATION_HOLD_MS),
    status: "active",
  };
}

function makeLevelDoc(storeId?: string, variantId?: string) {
  return {
    _id: new Types.ObjectId(),
    storeId: new Types.ObjectId(storeId ?? new Types.ObjectId().toHexString()),
    variantId: new Types.ObjectId(
      variantId ?? new Types.ObjectId().toHexString(),
    ),
    countryId: fixedCountryId,
    onHand: 10000,
    reserved: 0,
  };
}

function makeOrderDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(fixedOrderId),
    storeId: new Types.ObjectId(),
    countryId: fixedCountryId,
    status: "paid",
    version: 1,
    ...overrides,
  };
}

function makeMovementDoc() {
  return { _id: new Types.ObjectId() };
}

/** Builds a `.session(s).exec()` chain mock returning the given value. */
function sessionExecChain(value: unknown) {
  return {
    session: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(value),
    }),
  };
}

interface SessionMock {
  withTransaction: jest.Mock;
  abortTransaction: jest.Mock;
  endSession: jest.Mock;
}

/**
 * Mirrors mongoose session semantics: runs the unit of work, flags abort on
 * throw, always propagates the error. Supports swapping the per-attempt
 * behaviour via setTransactionImpl for retry-path tests.
 */
function makeSession(): SessionMock & {
  setTransactionImpl: (
    impl: (fn: (s: SessionMock) => Promise<unknown>) => Promise<unknown>,
  ) => void;
} {
  let impl: (
    fn: (s: SessionMock) => Promise<unknown>,
  ) => Promise<unknown> = async (fn) => fn(session);

  const session = {
    withTransaction: jest.fn(
      async (fn: (s: SessionMock) => Promise<unknown>) => {
        try {
          return await impl(fn);
        } catch (err) {
          (session as unknown as { aborted?: boolean }).aborted = true;
          throw err;
        }
      },
    ),
    abortTransaction: jest.fn(),
    endSession: jest.fn().mockResolvedValue(undefined),
    setTransactionImpl: (next: typeof impl) => {
      impl = next;
    },
  } as unknown as ReturnType<typeof makeSession>;
  return session;
}

// ─── Mock harness factory ─────────────────────────────────────────────────────

interface HarnessOverrides {
  /** Ordered results returned by stockLevelModel.findOneAndUpdate per call. */
  levelResults?: Array<unknown>;
  /** Ordered results returned by reservationModel.create per call. */
  reservationDocs?: Array<unknown>;
  /** Error thrown by reservationModel.create. */
  reservationCreateError?: Error;
  /** Result for orderModel.findOne (commit path). */
  orderOne?: unknown;
  /** Result for reservationModel.find (active holds for commit). */
  activeReservations?: Array<unknown>;
  /** Per-call results of Reservation status flip (commit path). */
  flipResults?: Array<unknown>;
  /** Result of orderModel.findOneAndUpdate (commit step 5). */
  orderUpdateResult?: unknown;
  /** Store document returned by storeModel.findById. */
  storeDoc?: unknown;
}

function buildMocks(overrides: HarnessOverrides = {}) {
  const session = makeSession();

  const levelResults = overrides.levelResults ?? [makeLevelDoc()];
  let levelCall = 0;

  const stockLevelModel = {
    db: { startSession: jest.fn().mockResolvedValue(session) },
    findOne: jest.fn().mockReturnValue(sessionExecChain(makeLevelDoc())),
    findOneAndUpdate: jest.fn().mockImplementation(() => {
      const result = levelResults[Math.min(levelCall, levelResults.length - 1)];
      levelCall += 1;
      return Promise.resolve(result);
    }),
  };

  let reservationCall = 0;
  const reservationDocs = overrides.reservationDocs ?? [makeReservationDoc()];

  const defaultFlip = makeReservationDoc();
  const flipResults = overrides.flipResults ?? [
    Object.assign({}, defaultFlip, { status: "committed" }),
  ];
  let flipCall = 0;

  const reservationModel = {
    create: jest.fn().mockImplementation(() => {
      if (overrides.reservationCreateError) {
        return Promise.reject(overrides.reservationCreateError);
      }
      const doc =
        reservationDocs[Math.min(reservationCall, reservationDocs.length - 1)];
      reservationCall += 1;
      return Promise.resolve([doc]);
    }),
    findOne: jest
      .fn()
      .mockReturnValue(
        sessionExecChain(overrides.orderOne ?? makeReservationDoc()),
      ),
    find: jest
      .fn()
      .mockReturnValue(
        sessionExecChain(
          overrides.activeReservations ?? [makeReservationDoc()],
        ),
      ),
    findOneAndUpdate: jest.fn().mockImplementation(() => {
      const result = flipResults[Math.min(flipCall, flipResults.length - 1)];
      flipCall += 1;
      return Promise.resolve(result);
    }),
  };

  const stockMovementModel = {
    create: jest.fn().mockResolvedValue([makeMovementDoc()]),
  };

  const orderModel = {
    findOne: jest
      .fn()
      .mockReturnValue(
        sessionExecChain(
          "orderOne" in overrides ? overrides.orderOne : makeOrderDoc(),
        ),
      ),
    findOneAndUpdate: jest
      .fn()
      .mockReturnValue(
        Promise.resolve(
          "orderUpdateResult" in overrides
            ? overrides.orderUpdateResult
            : makeOrderDoc({ status: "confirmed", version: 2 }),
        ),
      ),
  };

  const storeDoc =
    "storeDoc" in overrides ? overrides.storeDoc : makeStoreDoc();
  const storeModel = {
    findById: jest.fn().mockReturnValue(sessionExecChain(storeDoc)),
  };

  const inventoryQueue = { add: jest.fn().mockResolvedValue({ id: "job-1" }) };

  return {
    session,
    stockLevelModel,
    reservationModel,
    stockMovementModel,
    orderModel,
    storeModel,
    inventoryQueue,
  };
}

type Mocks = ReturnType<typeof buildMocks>;

async function buildService(mocks: Mocks): Promise<ReservationService> {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      ReservationService,
      {
        provide: getModelToken("AccountingPeriod"),
        useValue: { findOne: async () => null },
      },
      {
        provide: getModelToken(Reservation.name),
        useValue: mocks.reservationModel,
      },
      {
        provide: getModelToken(StockLevel.name),
        useValue: mocks.stockLevelModel,
      },
      {
        provide: getModelToken(StockMovement.name),
        useValue: mocks.stockMovementModel,
      },
      { provide: getModelToken(Order.name), useValue: mocks.orderModel },
      { provide: getModelToken(Store.name), useValue: mocks.storeModel },
      {
        provide: getQueueToken(QUEUE_NAMES.INVENTORY),
        useValue: mocks.inventoryQueue,
      },
    ],
  }).compile();
  return module.get<ReservationService>(ReservationService);
}

// ─── Property 24: Stock Reservation Prevents Oversell ────────────────────────

describe("Property 24: Stock Reservation Prevents Oversell (Requirement 21.1)", () => {
  it("property: reserve() sends exact qty in $expr availability filter and $inc for arbitrary qty values", async () => {
    await fc.assert(
      fc.asyncProperty(qtyArb, async (qty) => {
        const mocks = buildMocks({ levelResults: [makeLevelDoc()] });
        const service = await buildService(mocks);

        const line: ReservationLine[] = [
          {
            storeId: new Types.ObjectId().toHexString(),
            variantId: new Types.ObjectId().toHexString(),
            qty,
          },
        ];

        await service.reserve(fixedOrderId, line);

        expect(mocks.stockLevelModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        const [filter, update] = mocks.stockLevelModel.findOneAndUpdate.mock
          .calls[0] as unknown as [
          Record<string, unknown>,
          Record<string, unknown>,
        ];

        // Atomic availability guard: onHand - reserved >= qty
        expect(filter["$expr"]).toEqual({
          $gte: [{ $subtract: ["$onHand", "$reserved"] }, qty],
        });

        // Only reserved is incremented — onHand is never touched
        const inc = update["$inc"] as Record<string, unknown>;
        expect(inc).toEqual({ reserved: qty });
        expect(inc["onHand"]).toBeUndefined();
      }),
      { numRuns: 50 },
    );
  });

  it("property: ConflictException with INSUFFICIENT_STOCK when findOneAndUpdate returns null for arbitrary qty", async () => {
    await fc.assert(
      fc.asyncProperty(qtyArb, async (qty) => {
        const mocks = buildMocks({ levelResults: [null] });
        const service = await buildService(mocks);

        const line: ReservationLine[] = [
          {
            storeId: new Types.ObjectId().toHexString(),
            variantId: new Types.ObjectId().toHexString(),
            qty,
          },
        ];

        let caught: unknown;
        try {
          await service.reserve(fixedOrderId, line);
        } catch (err) {
          caught = err;
        }

        expect(caught).toBeInstanceOf(ConflictException);
        const response = (caught as ConflictException).getResponse() as Record<
          string,
          unknown
        >;
        expect(response["code"]).toBe(ErrorCode.INSUFFICIENT_STOCK);

        // No Reservation documents created and no delayed jobs enqueued
        expect(mocks.reservationModel.create).not.toHaveBeenCalled();
        expect(mocks.inventoryQueue.add).not.toHaveBeenCalled();
      }),
      { numRuns: 30 },
    );
  });
});

// ─── Property 25: Multi-Line Reservation Is Atomic ───────────────────────────

describe("Property 25: Multi-Line Reservation Is Atomic (Requirement 21.2)", () => {
  it("property: all writes for valid multi-line reservations share one session and transaction", async () => {
    await fc.assert(
      fc.asyncProperty(linesArb, async (lines) => {
        // Provide a successful level doc for every line
        const levelResults = lines.map((l) =>
          makeLevelDoc(l.storeId, l.variantId),
        );
        const reservationDocs = lines.map((l) =>
          makeReservationDoc(l.storeId, l.variantId, l.qty),
        );
        const mocks = buildMocks({ levelResults, reservationDocs });
        const service = await buildService(mocks);

        const created = await service.reserve(fixedOrderId, lines);

        // Exactly one session opened and one transaction wrapping all lines
        expect(mocks.stockLevelModel.db.startSession).toHaveBeenCalledTimes(1);
        expect(mocks.session.withTransaction).toHaveBeenCalledTimes(1);
        expect(mocks.session.endSession).toHaveBeenCalledTimes(1);

        // Every availability check and every reservation creation fired
        expect(mocks.stockLevelModel.findOneAndUpdate).toHaveBeenCalledTimes(
          lines.length,
        );
        expect(mocks.reservationModel.create).toHaveBeenCalledTimes(
          lines.length,
        );

        // All Reservation inserts used the same transaction session
        const allSessionOpts = mocks.reservationModel.create.mock.calls.map(
          (c) => (c[1] as Record<string, unknown>)["session"],
        );
        for (const sessionOpt of allSessionOpts) {
          expect(sessionOpt).toBe(mocks.session);
        }

        // One delayed release job per successfully created reservation
        expect(mocks.inventoryQueue.add).toHaveBeenCalledTimes(created.length);
      }),
      { numRuns: 30 },
    );
  });

  it("property: when the nth line fails, error propagates, Reservation creation stops, zero jobs enqueued", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 5 }),
        fc.integer({ min: 1, max: 4 }),
        async (lineCount, failAtIndex) => {
          // failAtIndex must be within [0, lineCount-1]
          const n = failAtIndex % lineCount;

          // Build lines
          const lines: ReservationLine[] = Array.from(
            { length: lineCount },
            () => ({
              storeId: new Types.ObjectId().toHexString(),
              variantId: new Types.ObjectId().toHexString(),
              qty: 1,
            }),
          );

          // levelResults: succeed for lines before n, fail (null) at n
          const levelResults = Array.from({ length: lineCount }, (_, i) =>
            i === n ? null : makeLevelDoc(lines[i].storeId, lines[i].variantId),
          );
          // reservationDocs: only needed for lines before the failure
          const reservationDocs = lines
            .slice(0, n)
            .map((l) => makeReservationDoc(l.storeId, l.variantId, l.qty));

          const mocks = buildMocks({ levelResults, reservationDocs });
          const service = await buildService(mocks);

          let caught: unknown;
          try {
            await service.reserve(fixedOrderId, lines);
          } catch (err) {
            caught = err;
          }

          // Must have thrown ConflictException
          expect(caught).toBeInstanceOf(ConflictException);
          const response = (
            caught as ConflictException
          ).getResponse() as Record<string, unknown>;
          expect(response["code"]).toBe(ErrorCode.INSUFFICIENT_STOCK);

          // Reservation creation stopped at the failing line (n creates, not n+1)
          expect(mocks.reservationModel.create).toHaveBeenCalledTimes(n);

          // Transaction was aborted
          expect(
            (mocks.session as unknown as { aborted?: boolean }).aborted,
          ).toBe(true);

          // No delayed release jobs scheduled for a failed transaction
          expect(mocks.inventoryQueue.add).not.toHaveBeenCalled();

          // Session cleaned up
          expect(mocks.session.endSession).toHaveBeenCalledTimes(1);
        },
      ),
      { numRuns: 40 },
    );
  });
});

// ─── Property 28: Stock Commit Is Atomic With Order Confirmation ──────────────

describe("Property 28: Stock Commit Is Atomic With Order Confirmation (Requirement 22.1)", () => {
  it("property: commit() decrements both reserved and onHand atomically for arbitrary orderId strings", async () => {
    await fc.assert(
      fc.asyncProperty(hexIdArb, async (rawOrderId) => {
        // Ensure the generated hex string is a valid ObjectId
        if (!Types.ObjectId.isValid(rawOrderId)) return;

        const orderDoc = makeOrderDoc({
          _id: new Types.ObjectId(rawOrderId),
          status: "paid",
        });
        const reservationDoc = makeReservationDoc();
        const mocks = buildMocks({
          orderOne: orderDoc,
          activeReservations: [reservationDoc],
          flipResults: [
            Object.assign({}, reservationDoc, { status: "committed" }),
          ],
        });
        const service = await buildService(mocks);

        const result = await service.commit(rawOrderId, { sleep: jest.fn() });

        expect(result.orderStatus).toBe("confirmed");

        // Steps 2+3: single $inc covers both reserved and onHand
        expect(mocks.stockLevelModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        const [, levelUpdate, levelOpts] = mocks.stockLevelModel
          .findOneAndUpdate.mock.calls[0] as unknown as [
          Record<string, unknown>,
          Record<string, unknown>,
          Record<string, unknown>,
        ];
        expect(levelUpdate["$inc"]).toEqual({
          reserved: -reservationDoc.qty,
          onHand: -reservationDoc.qty,
        });
        expect(levelOpts["session"]).toBe(mocks.session);

        // Step 4: one sale movement per reservation line
        expect(mocks.stockMovementModel.create).toHaveBeenCalledTimes(1);
        const [moveDocs, moveOpts] = mocks.stockMovementModel.create.mock
          .calls[0] as unknown as [
          Array<Record<string, unknown>>,
          Record<string, unknown>,
        ];
        expect(moveDocs[0]["type"]).toBe("sale");
        expect(moveDocs[0]["reference"]).toBe(SALE_MOVEMENT_REFERENCE);
        expect(moveOpts["session"]).toBe(mocks.session);

        // Step 5: exactly one Order update with paid→confirmed + version $inc
        expect(mocks.orderModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        const [orderFilter, orderUpdate, orderOpts] = mocks.orderModel
          .findOneAndUpdate.mock.calls[0] as unknown as [
          Record<string, unknown>,
          Record<string, unknown>,
          Record<string, unknown>,
        ];
        expect(String(orderFilter["_id"])).toBe(rawOrderId);
        expect(orderFilter["status"]).toBe("paid");
        expect(orderUpdate["$set"]).toEqual({ status: "confirmed" });
        expect(orderUpdate["$inc"]).toEqual({ version: 1 });
        expect(orderOpts["session"]).toBe(mocks.session);

        // All writes in one session, one transaction
        expect(mocks.stockLevelModel.db.startSession).toHaveBeenCalledTimes(1);
        expect(mocks.session.withTransaction).toHaveBeenCalledTimes(1);
        expect(mocks.session.endSession).toHaveBeenCalledTimes(1);

        // commit() never enqueues delayed jobs
        expect(mocks.inventoryQueue.add).not.toHaveBeenCalled();
      }),
      { numRuns: 30 },
    );
  });

  it("property: ConflictException with ORDER_VERSION_CONFLICT when Order update returns null for arbitrary orderId", async () => {
    await fc.assert(
      fc.asyncProperty(hexIdArb, async (rawOrderId) => {
        if (!Types.ObjectId.isValid(rawOrderId)) return;

        const orderDoc = makeOrderDoc({
          _id: new Types.ObjectId(rawOrderId),
          status: "paid",
        });
        const reservationDoc = makeReservationDoc();
        const mocks = buildMocks({
          orderOne: orderDoc,
          activeReservations: [reservationDoc],
          flipResults: [
            Object.assign({}, reservationDoc, { status: "committed" }),
          ],
          orderUpdateResult: null,
        });
        const service = await buildService(mocks);

        let caught: unknown;
        try {
          await service.commit(rawOrderId, { sleep: jest.fn() });
        } catch (err) {
          caught = err;
        }

        expect(caught).toBeInstanceOf(ConflictException);
        const response = (caught as ConflictException).getResponse() as Record<
          string,
          unknown
        >;
        expect(response["code"]).toBe(ErrorCode.ORDER_VERSION_CONFLICT);

        // Transaction was aborted due to the conflict
        expect(
          (mocks.session as unknown as { aborted?: boolean }).aborted,
        ).toBe(true);

        // No delayed jobs enqueued
        expect(mocks.inventoryQueue.add).not.toHaveBeenCalled();

        // Session cleaned up
        expect(mocks.session.endSession).toHaveBeenCalledTimes(1);
      }),
      { numRuns: 30 },
    );
  });

  it("property: commit() issues one Order update regardless of the number of active reservation lines", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 5 }), async (lineCount) => {
        const reservationDocs = Array.from({ length: lineCount }, () =>
          makeReservationDoc(),
        );
        const flipResults = reservationDocs.map((r) =>
          Object.assign({}, r, { status: "committed" }),
        );
        const mocks = buildMocks({
          activeReservations: reservationDocs,
          flipResults,
          levelResults: Array.from({ length: lineCount }, () => makeLevelDoc()),
        });
        const service = await buildService(mocks);

        const result = await service.commit(fixedOrderId, {
          sleep: jest.fn(),
        });

        expect(result.committed).toHaveLength(lineCount);

        // Exactly one reservation-flip, one stock-level decrement, and one
        // movement per line
        expect(mocks.reservationModel.findOneAndUpdate).toHaveBeenCalledTimes(
          lineCount,
        );
        expect(mocks.stockLevelModel.findOneAndUpdate).toHaveBeenCalledTimes(
          lineCount,
        );
        expect(mocks.stockMovementModel.create).toHaveBeenCalledTimes(
          lineCount,
        );

        // But exactly ONE Order update regardless of line count
        expect(mocks.orderModel.findOneAndUpdate).toHaveBeenCalledTimes(1);

        // All in one transaction
        expect(mocks.session.withTransaction).toHaveBeenCalledTimes(1);
      }),
      { numRuns: 20 },
    );
  });
});
