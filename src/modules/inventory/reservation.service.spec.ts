/**
 * Unit tests for ReservationService.reserve() (Task 18.1).
 *
 * Requirements 21.1 (atomic no-oversell guard), 21.2 (multi-line
 * transaction rollback), 21.3 (Reservation document per line) and
 * 21.4 (delayed ReleaseReservationJob enqueue).
 *
 * The Mongoose model/session layer and the BullMQ inventory queue are
 * mocked (same approach as inventory.service.spec.ts) so no live MongoDB
 * replica set or Redis is required.
 */

import { Test, TestingModule } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { getQueueToken } from "@nestjs/bullmq";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { Types } from "mongoose";
import {
  ReservationService,
  RESERVATION_HOLD_MS,
  RELEASE_RESERVATION_JOB_NAME,
  RELEASE_MOVEMENT_REFERENCE,
  SALE_MOVEMENT_REFERENCE,
  COMMIT_BACKOFF_BASE_MS,
  type ReservationLine,
} from "./reservation.service";
import { Reservation } from "./schemas/reservation.schema";
import { StockLevel } from "./schemas/stock-level.schema";
import { StockMovement } from "./schemas/stock-movement.schema";
import { Order } from "../orders/schemas/order.schema";
import { Store } from "../organisation/schemas/store.schema";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

// ─── Fixture helpers ──────────────────────────────────────────────────────────

const mockOrderId = new Types.ObjectId().toHexString();
const mockStoreId = new Types.ObjectId().toHexString();
const mockOtherStoreId = new Types.ObjectId().toHexString();
const mockVariantId = new Types.ObjectId().toHexString();
const mockOtherVariantId = new Types.ObjectId().toHexString();
const mockCountryId = new Types.ObjectId();
const mockOtherCountryId = new Types.ObjectId();
const mockReservationId = new Types.ObjectId().toHexString();

function makeStoreDoc(countryId: Types.ObjectId) {
  return { _id: new Types.ObjectId(), countryId };
}

function makeReservationDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    storeId: new Types.ObjectId(mockStoreId),
    countryId: mockCountryId,
    variantId: new Types.ObjectId(mockVariantId),
    orderId: new Types.ObjectId(mockOrderId),
    qty: 1,
    expiresAt: new Date(),
    status: "active",
    ...overrides,
  };
}

function makeLevelDoc() {
  return {
    _id: new Types.ObjectId(),
    storeId: new Types.ObjectId(mockStoreId),
    variantId: new Types.ObjectId(mockVariantId),
    onHand: 10,
    reserved: 1,
  };
}

function makeOrderDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(mockOrderId),
    storeId: new Types.ObjectId(mockStoreId),
    status: "paid",
    version: 1,
    ...overrides,
  };
}

function makeMovementDoc() {
  return { _id: new Types.ObjectId() };
}

/** Query mock for `.session(s).exec()` chains. */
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
 * Mirrors the mongoose session semantics relevant here: run the unit of work,
 * flag an abort when it throws, always propagate the error. Tests can swap
 * the per-attempt behaviour via `setTransactionImpl` (retry-path tests).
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

interface CommitMocksOverrides {
  storeDoc?: unknown;
  otherStoreDoc?: unknown;
  levelResults?: Array<unknown>;
  /** Per-call results returned by stockLevelModel.findOne (preorder bypass). */
  levelFindOneResults?: Array<unknown>;
  reservationDocs?: Array<unknown>;
  reservationCreateError?: Error;
  /** Reservation lookup result for release(). */
  reservationOne?: unknown;
  /** Active-reservation list returned to commit(). */
  activeReservations?: Array<unknown>;
  /** Per-call results of the Reservation status flip(s). */
  flipResults?: Array<unknown>;
  /** Order lookup result inside commit(). */
  orderOne?: unknown;
  /** Result of the Order paid → confirmed update. */
  orderUpdateResult?: unknown;
  /** StockMovement create result docs. */
  movementDocs?: Array<unknown>;
  movementCreateError?: Error;
  /** Replaces the transaction body behaviour (retry-path tests). */
  withTransactionImpl?: (
    fn: (s: SessionMock) => Promise<unknown>,
  ) => Promise<unknown>;
}

function buildMocks(overrides: CommitMocksOverrides = {}) {
  const session = makeSession();
  if (overrides.withTransactionImpl) {
    session.setTransactionImpl(overrides.withTransactionImpl);
  }

  const storeDocs: Record<string, unknown> = {
    [mockStoreId]:
      "storeDoc" in overrides
        ? overrides.storeDoc
        : makeStoreDoc(mockCountryId),
    [mockOtherStoreId]:
      "otherStoreDoc" in overrides
        ? overrides.otherStoreDoc
        : makeStoreDoc(mockOtherCountryId),
  };

  const levelResults = overrides.levelResults ?? [makeLevelDoc()];
  let levelCall = 0;
  // Ordered log of transactional writes — lets tests assert the design.md
  // step order without depending on jest invocationCallOrder internals.
  const writeOrder: string[] = [];
  const levelFindOneResults = overrides.levelFindOneResults ?? [makeLevelDoc()];
  let levelFindOneCall = 0;
  const stockLevelModel = {
    db: { startSession: jest.fn().mockResolvedValue(session) },
    findOne: jest.fn().mockImplementation(() => {
      const result =
        levelFindOneResults[
          Math.min(levelFindOneCall, levelFindOneResults.length - 1)
        ];
      levelFindOneCall += 1;
      return sessionExecChain(result);
    }),
    findOneAndUpdate: jest.fn().mockImplementation(() => {
      writeOrder.push("stock-level-update");
      const result = levelResults[Math.min(levelCall, levelResults.length - 1)];
      levelCall += 1;
      return Promise.resolve(result);
    }),
  };

  const defaultFlip = makeReservationDoc({ status: "committed" });
  const flipResults = overrides.flipResults ?? [defaultFlip];
  let flipCall = 0;

  const reservationModel = {
    create: jest.fn().mockImplementation(() => {
      if (overrides.reservationCreateError) {
        return Promise.reject(overrides.reservationCreateError);
      }
      const doc = (overrides.reservationDocs ?? [makeReservationDoc()])[
        Math.min(
          reservationCall,
          (overrides.reservationDocs ?? [null]).length - 1,
        )
      ];
      reservationCall += 1;
      return Promise.resolve([doc]);
    }),
    findOne: jest
      .fn()
      .mockReturnValue(
        sessionExecChain(
          "reservationOne" in overrides
            ? overrides.reservationOne
            : makeReservationDoc(),
        ),
      ),
    find: jest
      .fn()
      .mockReturnValue(
        sessionExecChain(
          overrides.activeReservations ?? [makeReservationDoc()],
        ),
      ),
    findOneAndUpdate: jest.fn().mockImplementation(() => {
      writeOrder.push("reservation-flip");
      const result = flipResults[Math.min(flipCall, flipResults.length - 1)];
      flipCall += 1;
      return Promise.resolve(result);
    }),
  };
  let reservationCall = 0;

  const stockMovementModel = {
    create: jest.fn().mockImplementation(() => {
      if (overrides.movementCreateError) {
        return Promise.reject(overrides.movementCreateError);
      }
      writeOrder.push("stock-movement-create");
      const doc = (overrides.movementDocs ?? [makeMovementDoc()])[0];
      return Promise.resolve([doc]);
    }),
  };

  const orderModel = {
    findOne: jest
      .fn()
      .mockReturnValue(
        sessionExecChain(
          "orderOne" in overrides ? overrides.orderOne : makeOrderDoc(),
        ),
      ),
    findOneAndUpdate: jest.fn().mockImplementation(() => {
      writeOrder.push("order-update");
      return Promise.resolve(
        "orderUpdateResult" in overrides
          ? overrides.orderUpdateResult
          : makeOrderDoc({ status: "confirmed", version: 2 }),
      );
    }),
  };

  const storeModel = {
    findById: jest
      .fn()
      .mockImplementation((id: string) =>
        sessionExecChain(storeDocs[id] ?? null),
      ),
  };

  const inventoryQueue = { add: jest.fn().mockResolvedValue({ id: "job" }) };

  return {
    session,
    stockLevelModel,
    reservationModel,
    stockMovementModel,
    orderModel,
    storeModel,
    inventoryQueue,
    writeOrder,
    levelCallCount: () => levelCall,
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
      {
        provide: getModelToken(Order.name),
        useValue: mocks.orderModel,
      },
      { provide: getModelToken(Store.name), useValue: mocks.storeModel },
      {
        provide: getQueueToken(QUEUE_NAMES.INVENTORY),
        useValue: mocks.inventoryQueue,
      },
    ],
  }).compile();
  return module.get<ReservationService>(ReservationService);
}

const singleLine: ReservationLine[] = [
  { storeId: mockStoreId, variantId: mockVariantId, qty: 3 },
];

const twoLines: ReservationLine[] = [
  { storeId: mockStoreId, variantId: mockVariantId, qty: 2 },
  { storeId: mockOtherStoreId, variantId: mockOtherVariantId, qty: 1 },
];

// ─── Requirement 21.1 — atomic single-line reservation ────────────────────────

describe("ReservationService.reserve() single line (Requirement 21.1)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2025-01-15T10:00:00.000Z"));
  });
  afterEach(() => jest.useRealTimers());

  it("increments reserved via an atomic $expr availability guard inside the session", async () => {
    const mocks = buildMocks();
    const service = await buildService(mocks);

    await service.reserve(mockOrderId, singleLine);

    expect(mocks.stockLevelModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter, update, opts] = mocks.stockLevelModel.findOneAndUpdate.mock
      .calls[0] as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
    ];

    expect(String(filter["storeId"])).toBe(mockStoreId);
    expect(String(filter["variantId"])).toBe(mockVariantId);
    // No-oversell predicate: available = onHand - reserved >= qty
    expect(filter["$expr"]).toEqual({
      $gte: [{ $subtract: ["$onHand", "$reserved"] }, 3],
    });

    const inc = update["$inc"] as Record<string, unknown>;
    expect(inc).toEqual({ reserved: 3 });

    expect(opts["new"]).toBe(true);
    expect(opts["session"]).toBe(mocks.session);
    expect(opts["upsert"]).toBeUndefined();
  });

  it("creates a Reservation document with status 'active' and the hold expiry", async () => {
    const mocks = buildMocks();
    const service = await buildService(mocks);

    const expiresAt = new Date(Date.now() + RESERVATION_HOLD_MS);
    const created = await service.reserve(mockOrderId, singleLine, {
      expiresAt,
    });

    expect(created).toHaveLength(1);
    expect(mocks.reservationModel.create).toHaveBeenCalledTimes(1);
    const [docs, options] = mocks.reservationModel.create.mock
      .calls[0] as unknown as [
      Array<Record<string, unknown>>,
      Record<string, unknown>,
    ];
    const reservation = docs[0];
    expect(String(reservation["storeId"])).toBe(mockStoreId);
    expect(String(reservation["variantId"])).toBe(mockVariantId);
    expect(String(reservation["orderId"])).toBe(mockOrderId);
    expect(reservation["qty"]).toBe(3);
    expect(reservation["status"]).toBe("active");
    expect(reservation["expiresAt"]).toBe(expiresAt);
    expect(String(reservation["countryId"])).toBe(String(mockCountryId));

    // Created inside the same transaction session
    expect(options["session"]).toBe(mocks.session);
  });

  it("returns [] without opening a session when there are no lines", async () => {
    const mocks = buildMocks();
    const service = await buildService(mocks);

    await expect(service.reserve(mockOrderId, [])).resolves.toEqual([]);
    expect(mocks.stockLevelModel.db.startSession).not.toHaveBeenCalled();
    expect(mocks.inventoryQueue.add).not.toHaveBeenCalled();
  });

  it("rejects invalid qty / ids with 400 INVALID_AMOUNT before any session work", async () => {
    const mocks = buildMocks();
    const service = await buildService(mocks);

    await expect(
      service.reserve(mockOrderId, [
        { storeId: mockStoreId, variantId: mockVariantId, qty: 0 },
      ]),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.reserve("not-an-object-id", singleLine),
    ).rejects.toThrow(BadRequestException);

    expect(mocks.stockLevelModel.db.startSession).not.toHaveBeenCalled();
    expect(mocks.reservationModel.create).not.toHaveBeenCalled();
    expect(mocks.inventoryQueue.add).not.toHaveBeenCalled();
  });

  it("throws NotFoundException when the fulfilling store is unknown", async () => {
    const mocks = buildMocks({ storeDoc: null });
    const service = await buildService(mocks);

    await expect(service.reserve(mockOrderId, singleLine)).rejects.toThrow(
      NotFoundException,
    );
    expect(mocks.stockLevelModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.reservationModel.create).not.toHaveBeenCalled();
    expect(mocks.inventoryQueue.add).not.toHaveBeenCalled();
    expect(mocks.session.endSession).toHaveBeenCalled();
  });

  it("throws 409 INSUFFICIENT_STOCK, writes nothing, and flags a transaction abort", async () => {
    const mocks = buildMocks({ levelResults: [null] });
    const service = await buildService(mocks);

    await expect(service.reserve(mockOrderId, singleLine)).rejects.toThrow(
      ConflictException,
    );

    expect(mocks.reservationModel.create).not.toHaveBeenCalled();
    expect(mocks.inventoryQueue.add).not.toHaveBeenCalled();
    expect(mocks.session.withTransaction).toHaveBeenCalledTimes(1);
    expect((mocks.session as unknown as { aborted?: boolean }).aborted).toBe(
      true,
    );
    expect(mocks.session.endSession).toHaveBeenCalled();
  });
});

// ─── Preorder bypass (FEAT-002) ───────────────────────────────────────────────

describe("ReservationService.reserve() preorder bypass (FEAT-002)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2025-01-15T10:00:00.000Z"));
  });
  afterEach(() => jest.useRealTimers());

  it("does not throw INSUFFICIENT_STOCK when StockLevel.preorderEnabled=true and onHand=0", async () => {
    const preorderLevel = {
      _id: new Types.ObjectId(),
      storeId: new Types.ObjectId(mockStoreId),
      variantId: new Types.ObjectId(mockVariantId),
      onHand: 0,
      reserved: 0,
      preorderEnabled: true,
    };
    const preorderReservation = makeReservationDoc({ type: "preorder" });
    const mocks = buildMocks({
      levelFindOneResults: [preorderLevel],
      reservationDocs: [preorderReservation],
    });
    const service = await buildService(mocks);

    const created = await service.reserve(mockOrderId, singleLine);

    expect(created).toHaveLength(1);
    // Oversell guard (findOneAndUpdate) must NOT be called for preorder
    expect(mocks.stockLevelModel.findOneAndUpdate).not.toHaveBeenCalled();
    // A Reservation with type='preorder' must be created
    expect(mocks.reservationModel.create).toHaveBeenCalledTimes(1);
    const [docs] = mocks.reservationModel.create.mock.calls[0] as unknown as [
      Array<Record<string, unknown>>,
    ];
    expect(docs[0]["type"]).toBe("preorder");
    expect(mocks.inventoryQueue.add).toHaveBeenCalledTimes(1);
  });

  it("still guards standard reservations when preorderEnabled=false", async () => {
    const standardLevel = {
      _id: new Types.ObjectId(),
      storeId: new Types.ObjectId(mockStoreId),
      variantId: new Types.ObjectId(mockVariantId),
      onHand: 0,
      reserved: 0,
      preorderEnabled: false,
    };
    const mocks = buildMocks({
      levelFindOneResults: [standardLevel],
      levelResults: [null], // oversell guard returns null → 409
    });
    const service = await buildService(mocks);

    await expect(service.reserve(mockOrderId, singleLine)).rejects.toThrow(
      ConflictException,
    );
    expect(mocks.stockLevelModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });
});

// ─── Requirement 21.2 — multi-line atomicity ─────────────────────────────────

describe("ReservationService.reserve() multi-line atomicity (Requirement 21.2)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2025-01-15T10:00:00.000Z"));
  });
  afterEach(() => jest.useRealTimers());

  it("reserves every line and creates every Reservation in one session", async () => {
    const mocks = buildMocks({
      levelResults: [makeLevelDoc(), makeLevelDoc()],
      reservationDocs: [makeReservationDoc(), makeReservationDoc()],
    });
    const service = await buildService(mocks);

    const created = await service.reserve(mockOrderId, twoLines);

    expect(created).toHaveLength(2);
    expect(mocks.stockLevelModel.db.startSession).toHaveBeenCalledTimes(1);
    expect(mocks.session.withTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.session.endSession).toHaveBeenCalledTimes(1);

    // Both availability checks targeted the right (store, variant) pairs
    const filters = mocks.stockLevelModel.findOneAndUpdate.mock.calls.map(
      (c) => c[0] as Record<string, unknown>,
    );
    expect(String(filters[0]["storeId"])).toBe(mockStoreId);
    expect(String(filters[0]["variantId"])).toBe(mockVariantId);
    expect(String(filters[1]["storeId"])).toBe(mockOtherStoreId);
    expect(String(filters[1]["variantId"])).toBe(mockOtherVariantId);

    // Both Reservation inserts shared the transaction session
    expect(mocks.reservationModel.create).toHaveBeenCalledTimes(2);
    const allOptions = mocks.reservationModel.create.mock.calls.map(
      (c) => c[1] as Record<string, unknown>,
    );
    expect(allOptions[0]["session"]).toBe(mocks.session);
    expect(allOptions[1]["session"]).toBe(mocks.session);
  });

  it("looks the store up once per distinct store inside the transaction", async () => {
    const mocks = buildMocks({
      levelResults: [makeLevelDoc(), makeLevelDoc()],
      reservationDocs: [makeReservationDoc(), makeReservationDoc()],
    });
    const service = await buildService(mocks);

    await service.reserve(mockOrderId, [
      { storeId: mockStoreId, variantId: mockVariantId, qty: 1 },
      { storeId: mockStoreId, variantId: mockOtherVariantId, qty: 1 },
    ]);

    expect(mocks.storeModel.findById).toHaveBeenCalledTimes(1);
  });

  it("aborts the transaction when a later line fails and stops creating reservations", async () => {
    // Line 1 passes, line 2 fails its availability predicate
    const mocks = buildMocks({
      levelResults: [makeLevelDoc(), null],
      reservationDocs: [makeReservationDoc()],
    });
    const service = await buildService(mocks);

    await expect(service.reserve(mockOrderId, twoLines)).rejects.toThrow(
      ConflictException,
    );

    // First line's writes were issued inside the aborted transaction...
    expect(mocks.stockLevelModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(mocks.reservationModel.create).toHaveBeenCalledTimes(1);
    // ...and no second Reservation nor any delayed job was scheduled.
    expect(mocks.reservationModel.create).not.toHaveBeenCalledTimes(2);
    expect(mocks.inventoryQueue.add).not.toHaveBeenCalled();
    expect((mocks.session as unknown as { aborted?: boolean }).aborted).toBe(
      true,
    );
    expect(mocks.session.endSession).toHaveBeenCalled();
  });

  it("aborts the transaction when a Reservation insert fails mid-order", async () => {
    const mocks = buildMocks({
      reservationCreateError: new Error("write failure"),
    });
    const service = await buildService(mocks);

    await expect(service.reserve(mockOrderId, singleLine)).rejects.toThrow(
      "write failure",
    );
    expect(mocks.inventoryQueue.add).not.toHaveBeenCalled();
    expect((mocks.session as unknown as { aborted?: boolean }).aborted).toBe(
      true,
    );
  });
});

// ─── Requirement 21.4 — delayed release job enqueue ──────────────────────────

describe("ReservationService.reserve() delayed release enqueue (Requirement 21.4)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2025-01-15T10:00:00.000Z"));
  });
  afterEach(() => jest.useRealTimers());

  it("enqueues one ReleaseReservationJob per hold with delay = expiresAt - now", async () => {
    const mocks = buildMocks({
      reservationDocs: [makeReservationDoc()],
    });
    const service = await buildService(mocks);

    const created = await service.reserve(mockOrderId, singleLine);

    expect(mocks.inventoryQueue.add).toHaveBeenCalledTimes(1);
    const [jobName, data, opts] = mocks.inventoryQueue.add.mock
      .calls[0] as unknown as [
      string,
      Record<string, unknown>,
      Record<string, unknown>,
    ];

    expect(jobName).toBe(RELEASE_RESERVATION_JOB_NAME);
    expect(data["reservationId"]).toBe(String(created[0]._id));
    expect(data["orderId"]).toBe(mockOrderId);
    expect(data["expiresAt"]).toBe(
      new Date(Date.now() + RESERVATION_HOLD_MS).toISOString(),
    );
    // Frozen clock: delay equals the full hold window
    expect(opts["delay"]).toBe(RESERVATION_HOLD_MS);
    expect(opts["jobId"]).toBe(
      `${RELEASE_RESERVATION_JOB_NAME}:${String(created[0]._id)}`,
    );
  });

  it("enqueues one job per line for multi-line orders, each keyed by its reservation id", async () => {
    const mocks = buildMocks({
      levelResults: [makeLevelDoc(), makeLevelDoc()],
      reservationDocs: [makeReservationDoc(), makeReservationDoc()],
    });
    const service = await buildService(mocks);

    const created = await service.reserve(mockOrderId, twoLines);

    expect(mocks.inventoryQueue.add).toHaveBeenCalledTimes(2);
    const jobIds = mocks.inventoryQueue.add.mock.calls.map(
      (c) => (c[2] as Record<string, unknown>)["jobId"],
    );
    expect(jobIds).toEqual([
      `${RELEASE_RESERVATION_JOB_NAME}:${String(created[0]._id)}`,
      `${RELEASE_RESERVATION_JOB_NAME}:${String(created[1]._id)}`,
    ]);
  });

  it("honours a custom expiresAt by delaying exactly until that timestamp", async () => {
    const mocks = buildMocks({ reservationDocs: [makeReservationDoc()] });
    const service = await buildService(mocks);

    const customTtlMs = 5 * 60 * 1000;
    const expiresAt = new Date(Date.now() + customTtlMs);
    await service.reserve(mockOrderId, singleLine, { expiresAt });

    const opts = mocks.inventoryQueue.add.mock.calls[0][2] as Record<
      string,
      unknown
    >;
    expect(opts["delay"]).toBe(customTtlMs);

    const [docs] = mocks.reservationModel.create.mock.calls[0] as unknown as [
      Array<Record<string, unknown>>,
    ];
    expect(docs[0]["expiresAt"]).toBe(expiresAt);
  });
});

// ─── Task 18.2 — release() ────────────────────────────────────────────────────

describe("ReservationService.release() (Task 18.2)", () => {
  it("releases an active hold: status flip, reserved decrement, reservation_release movement — one session", async () => {
    const hold = makeReservationDoc();
    const mocks = buildMocks({ reservationOne: hold });
    const service = await buildService(mocks);

    const result = await service.release(mockReservationId);

    expect(result.released).toBe(true);
    expect(result.reservation).toBeDefined();

    // Reservation lookup by id
    const [findFilter] = mocks.reservationModel.findOne.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(String(findFilter["_id"])).toBe(mockReservationId);

    // Conditional status flip inside the transaction session
    expect(mocks.reservationModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [flipFilter, flipUpdate, flipOpts] = mocks.reservationModel
      .findOneAndUpdate.mock.calls[0] as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(String(flipFilter["_id"])).toBe(mockReservationId);
    expect(flipFilter["status"]).toBe("active");
    expect(flipUpdate["$set"]).toEqual({ status: "released" });
    expect(flipOpts["new"]).toBe(true);
    expect(flipOpts["session"]).toBe(mocks.session);

    // StockLevel reserved decrement by the hold's qty
    expect(mocks.stockLevelModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [levelFilter, levelUpdate, levelOpts] = mocks.stockLevelModel
      .findOneAndUpdate.mock.calls[0] as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(String(levelFilter["storeId"])).toBe(mockStoreId);
    expect(String(levelFilter["variantId"])).toBe(mockVariantId);
    expect(levelUpdate["$inc"]).toEqual({ reserved: -hold.qty });
    expect(levelOpts["session"]).toBe(mocks.session);

    // Append-only reservation_release ledger entry keyed by the reservation id
    expect(mocks.stockMovementModel.create).toHaveBeenCalledTimes(1);
    const [docs, createOpts] = mocks.stockMovementModel.create.mock
      .calls[0] as unknown as [
      Array<Record<string, unknown>>,
      Record<string, unknown>,
    ];
    const movement = docs[0];
    expect(movement["type"]).toBe("reservation_release");
    expect(movement["qty"]).toBe(hold.qty);
    expect(movement["reference"]).toBe(RELEASE_MOVEMENT_REFERENCE);
    expect(movement["referenceId"]).toBe(String(hold._id));
    expect(String(movement["storeId"])).toBe(mockStoreId);
    expect(String(movement["variantId"])).toBe(mockVariantId);
    expect(String(movement["countryId"])).toBe(String(mockCountryId));
    expect(createOpts["session"]).toBe(mocks.session);

    // Release writes run in design.md order inside the one transaction
    expect(mocks.writeOrder).toEqual([
      "reservation-flip",
      "stock-level-update",
      "stock-movement-create",
    ]);

    // One transaction, one session, and no delayed-job enqueue on release
    expect(mocks.stockLevelModel.db.startSession).toHaveBeenCalledTimes(1);
    expect(mocks.session.withTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.session.endSession).toHaveBeenCalledTimes(1);
    expect(mocks.inventoryQueue.add).not.toHaveBeenCalled();
  });

  it("is an idempotent no-op when the hold is already released", async () => {
    const mocks = buildMocks({
      reservationOne: makeReservationDoc({ status: "released" }),
    });
    const service = await buildService(mocks);

    const result = await service.release(mockReservationId);

    expect(result.released).toBe(false);
    expect(mocks.reservationModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.stockLevelModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.stockMovementModel.create).not.toHaveBeenCalled();
    expect(mocks.session.endSession).toHaveBeenCalled();
  });

  it("is an idempotent no-op when a concurrent writer wins the status flip", async () => {
    const mocks = buildMocks({ flipResults: [null] });
    const service = await buildService(mocks);

    const result = await service.release(mockReservationId);

    expect(result.released).toBe(false);
    expect(mocks.stockLevelModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.stockMovementModel.create).not.toHaveBeenCalled();
  });

  it("throws NotFoundException for an unknown reservation id", async () => {
    const mocks = buildMocks({ reservationOne: null });
    const service = await buildService(mocks);

    await expect(service.release(mockReservationId)).rejects.toThrow(
      NotFoundException,
    );
    expect(mocks.stockMovementModel.create).not.toHaveBeenCalled();
    expect(mocks.session.endSession).toHaveBeenCalled();
  });

  it("rejects malformed ids with 400 before opening a session", async () => {
    const mocks = buildMocks();
    const service = await buildService(mocks);

    await expect(service.release("not-an-object-id")).rejects.toThrow(
      BadRequestException,
    );
    expect(mocks.stockLevelModel.db.startSession).not.toHaveBeenCalled();
  });
});

// ─── Task 18.2 — commit() (Requirements 22.1–22.3) ─────────────────────────────

describe("ReservationService.commit() five-step transaction (Requirements 22.1, 22.3)", () => {
  it("performs the ordered five-step writes inside a single session", async () => {
    const mocks = buildMocks();
    const service = await buildService(mocks);

    const result = await service.commit(mockOrderId, { sleep: jest.fn() });

    expect(result.orderStatus).toBe("confirmed");
    expect(result.committed).toHaveLength(1);

    // Order looked up first, inside the session
    const [orderFilter] = mocks.orderModel.findOne.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(String(orderFilter["_id"])).toBe(mockOrderId);

    // Active holds for the order queried with { orderId, status: 'active' }
    const [activeFilter] = mocks.reservationModel.find.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(String(activeFilter["orderId"])).toBe(mockOrderId);
    expect(activeFilter["status"]).toBe("active");

    // Step 1 — conditional Reservation → committed
    expect(mocks.reservationModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [flipFilter, flipUpdate, flipOpts] = mocks.reservationModel
      .findOneAndUpdate.mock.calls[0] as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(flipFilter["status"]).toBe("active");
    expect(flipUpdate["$set"]).toEqual({ status: "committed" });
    expect(flipOpts["session"]).toBe(mocks.session);

    // Steps 2 + 3 — reserved AND onHand decremented atomically
    expect(mocks.stockLevelModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [, levelUpdate, levelOpts] = mocks.stockLevelModel.findOneAndUpdate
      .mock.calls[0] as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(levelUpdate["$inc"]).toEqual({ reserved: -1, onHand: -1 });
    expect(levelOpts["session"]).toBe(mocks.session);

    // Step 4 — append-only 'sale' movement keyed by the order id
    expect(mocks.stockMovementModel.create).toHaveBeenCalledTimes(1);
    const [docs, movementOpts] = mocks.stockMovementModel.create.mock
      .calls[0] as unknown as [
      Array<Record<string, unknown>>,
      Record<string, unknown>,
    ];
    const movement = docs[0];
    expect(movement["type"]).toBe("sale");
    expect(movement["reference"]).toBe(SALE_MOVEMENT_REFERENCE);
    expect(movement["referenceId"]).toBe(mockOrderId);
    expect(String(movement["storeId"])).toBe(mockStoreId);
    expect(String(movement["variantId"])).toBe(mockVariantId);
    expect(String(movement["countryId"])).toBe(String(mockCountryId));
    expect(movementOpts["session"]).toBe(mocks.session);

    // Step 5 — optimistic-locked paid → confirmed with version $inc
    expect(mocks.orderModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [orderUpdateFilter, orderUpdate, orderUpdateOpts] = mocks.orderModel
      .findOneAndUpdate.mock.calls[0] as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(String(orderUpdateFilter["_id"])).toBe(mockOrderId);
    expect(orderUpdateFilter["status"]).toBe("paid");
    expect(orderUpdate["$set"]).toEqual({ status: "confirmed" });
    expect(orderUpdate["$inc"]).toEqual({ version: 1 });
    expect(orderUpdateOpts["session"]).toBe(mocks.session);

    // Exactly one transaction / session wraps every write
    expect(mocks.stockLevelModel.db.startSession).toHaveBeenCalledTimes(1);
    expect(mocks.session.withTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.session.endSession).toHaveBeenCalledTimes(1);
    expect(mocks.inventoryQueue.add).not.toHaveBeenCalled();

    // Steps run in the design.md §3 order within the transaction
    expect(mocks.writeOrder).toEqual([
      "reservation-flip",
      "stock-level-update",
      "stock-movement-create",
      "order-update",
    ]);
  });

  it("commits every active line for multi-line orders and updates the Order once", async () => {
    const mocks = buildMocks({
      activeReservations: [makeReservationDoc(), makeReservationDoc()],
      flipResults: [
        makeReservationDoc({ status: "committed" }),
        makeReservationDoc({ status: "committed" }),
      ],
    });
    const service = await buildService(mocks);

    const result = await service.commit(mockOrderId, { sleep: jest.fn() });

    expect(result.committed).toHaveLength(2);
    expect(mocks.reservationModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(mocks.stockLevelModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(mocks.stockMovementModel.create).toHaveBeenCalledTimes(2);
    expect(mocks.orderModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.session.withTransaction).toHaveBeenCalledTimes(1);
  });

  it("skips already-committed holds without double-decrementing stock", async () => {
    const mocks = buildMocks({
      activeReservations: [makeReservationDoc(), makeReservationDoc()],
      flipResults: [makeReservationDoc({ status: "committed" }), null],
    });
    const service = await buildService(mocks);

    const result = await service.commit(mockOrderId, { sleep: jest.fn() });

    // Only the hold whose conditional flip succeeded is decremented
    expect(result.committed).toHaveLength(1);
    expect(mocks.stockLevelModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.stockMovementModel.create).toHaveBeenCalledTimes(1);
  });

  it("is an idempotent no-op when the Order is already confirmed", async () => {
    const mocks = buildMocks({
      orderOne: makeOrderDoc({ status: "confirmed", version: 2 }),
    });
    const service = await buildService(mocks);

    const result = await service.commit(mockOrderId, { sleep: jest.fn() });

    expect(result.orderStatus).toBe("confirmed");
    expect(result.committed).toEqual([]);
    expect(mocks.reservationModel.find).not.toHaveBeenCalled();
    expect(mocks.reservationModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.stockLevelModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.stockMovementModel.create).not.toHaveBeenCalled();
    expect(mocks.orderModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("rejects Orders whose status cannot legally reach 'confirmed'", async () => {
    const mocks = buildMocks({
      orderOne: makeOrderDoc({ status: "pending_payment" }),
    });
    const service = await buildService(mocks);

    await expect(service.commit(mockOrderId)).rejects.toThrow(
      BadRequestException,
    );
    expect(mocks.reservationModel.find).not.toHaveBeenCalled();
    expect(mocks.stockMovementModel.create).not.toHaveBeenCalled();
    expect(mocks.orderModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.session.endSession).toHaveBeenCalled();
  });

  it("surfaces ORDER_VERSION_CONFLICT when the paid → confirmed update matches nothing", async () => {
    const mocks = buildMocks({ orderUpdateResult: null });
    const service = await buildService(mocks);

    await expect(service.commit(mockOrderId)).rejects.toThrow(
      ConflictException,
    );
    expect((mocks.session as unknown as { aborted?: boolean }).aborted).toBe(
      true,
    );
    expect(mocks.session.endSession).toHaveBeenCalled();
  });

  it("throws NotFoundException for an unknown order id", async () => {
    const mocks = buildMocks({ orderOne: null });
    const service = await buildService(mocks);

    await expect(service.commit(mockOrderId)).rejects.toThrow(
      NotFoundException,
    );
    expect(mocks.reservationModel.find).not.toHaveBeenCalled();
    expect(mocks.session.endSession).toHaveBeenCalled();
  });

  it("rejects malformed order ids with 400 before opening a session", async () => {
    const mocks = buildMocks();
    const service = await buildService(mocks);

    await expect(service.commit("not-an-object-id")).rejects.toThrow(
      BadRequestException,
    );
    expect(mocks.stockLevelModel.db.startSession).not.toHaveBeenCalled();
  });
});

// ─── Requirement 22.2 — transient-failure retry with exponential backoff ───────

describe("ReservationService.commit() retry behaviour (Requirement 22.2)", () => {
  function transientError(): Error {
    return Object.assign(new Error("transaction retry needed"), {
      errorLabels: ["TransientTransactionError"],
    });
  }

  it("retries a transient transaction failure and succeeds on the second attempt", async () => {
    let attempts = 0;
    const mocks = buildMocks({
      withTransactionImpl: async (fn) => {
        attempts += 1;
        if (attempts === 1) throw transientError();
        return fn(mocks.session);
      },
    });
    const service = await buildService(mocks);
    const sleep = jest.fn().mockResolvedValue(undefined);

    const result = await service.commit(mockOrderId, { sleep });

    expect(result.orderStatus).toBe("confirmed");
    expect(mocks.session.withTransaction).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(COMMIT_BACKOFF_BASE_MS);
    // Only the successful attempt performed writes
    expect(mocks.orderModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.stockMovementModel.create).toHaveBeenCalledTimes(1);
  });

  it("gives up after three attempts and propagates the transient error", async () => {
    const mocks = buildMocks({
      withTransactionImpl: async () => {
        throw transientError();
      },
    });
    const service = await buildService(mocks);
    const sleep = jest.fn().mockResolvedValue(undefined);

    await expect(service.commit(mockOrderId, { sleep })).rejects.toThrow(
      "transaction retry needed",
    );

    expect(mocks.session.withTransaction).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenNthCalledWith(1, COMMIT_BACKOFF_BASE_MS);
    expect(sleep).toHaveBeenNthCalledWith(2, COMMIT_BACKOFF_BASE_MS * 2);
    expect(mocks.orderModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("propagates non-transient errors immediately without retrying", async () => {
    const mocks = buildMocks({
      withTransactionImpl: async () => {
        throw new ConflictException("business failure");
      },
    });
    const service = await buildService(mocks);
    const sleep = jest.fn().mockResolvedValue(undefined);

    await expect(service.commit(mockOrderId, { sleep })).rejects.toThrow(
      ConflictException,
    );
    expect(mocks.session.withTransaction).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});
