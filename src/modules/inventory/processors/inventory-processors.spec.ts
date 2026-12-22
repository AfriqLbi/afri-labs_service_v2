/**
 * Unit tests for inventory BullMQ processors (Task 18.3).
 *
 * Requirements: 21.4, 21.5, 23.1–23.4, 40.4
 *
 * All external dependencies (ReservationService, Mongoose models, BullMQ
 * queues) are mocked with jest.fn() — no live MongoDB or Redis required.
 * Pattern mirrors inventory.service.spec.ts.
 */

import { Test, TestingModule } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { getQueueToken } from "@nestjs/bullmq";
import { Types } from "mongoose";
import { Job } from "bullmq";

import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import { Reservation } from "../schemas/reservation.schema";
import { StockLevel } from "../schemas/stock-level.schema";
import {
  ReservationService,
  RELEASE_RESERVATION_JOB_NAME,
} from "../reservation.service";

import {
  ReleaseReservationProcessor,
  ReleaseReservationJobData,
} from "./release-reservation.processor";
import {
  SweepExpiredReservationsProcessor,
  SWEEP_EXPIRED_JOB_NAME,
} from "./sweep-expired-reservations.processor";
import {
  LowStockCheckProcessor,
  LOW_STOCK_CHECK_JOB_NAME,
  LOW_STOCK_ALERT_JOB_NAME,
} from "./low-stock-check.processor";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeJob(name: string, data: Record<string, unknown> = {}): Job {
  return { id: "job-1", name, data } as unknown as Job;
}

const mockReservationId = new Types.ObjectId().toHexString();
const mockOrderId = new Types.ObjectId().toHexString();
const mockStoreId = new Types.ObjectId().toHexString();
const mockVariantId = new Types.ObjectId().toHexString();
const mockReservationDoc = {
  _id: new Types.ObjectId(mockReservationId),
  storeId: new Types.ObjectId(mockStoreId),
  variantId: new Types.ObjectId(mockVariantId),
  qty: 2,
  status: "active",
  expiresAt: new Date(Date.now() - 1000),
};

function makeLevelDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    storeId: new Types.ObjectId(mockStoreId),
    variantId: new Types.ObjectId(mockVariantId),
    onHand: 5,
    reserved: 2,
    lowStockThreshold: 10,
    ...overrides,
  };
}

// ─── ReleaseReservationProcessor ─────────────────────────────────────────────

describe("ReleaseReservationProcessor (Task 18.3)", () => {
  let processor: ReleaseReservationProcessor;
  let reservationService: { release: jest.Mock };

  beforeEach(async () => {
    reservationService = { release: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReleaseReservationProcessor,
        { provide: ReservationService, useValue: reservationService },
      ],
    }).compile();

    processor = module.get<ReleaseReservationProcessor>(
      ReleaseReservationProcessor,
    );
  });

  it("delegates to ReservationService.release() with the reservationId from job data", async () => {
    reservationService.release.mockResolvedValue({
      released: true,
      reservation: mockReservationDoc,
    });

    const data: ReleaseReservationJobData = {
      reservationId: mockReservationId,
      orderId: mockOrderId,
      expiresAt: new Date().toISOString(),
    };

    await processor.process(
      makeJob(
        RELEASE_RESERVATION_JOB_NAME,
        data as unknown as Record<string, unknown>,
      ),
    );

    expect(reservationService.release).toHaveBeenCalledTimes(1);
    expect(reservationService.release).toHaveBeenCalledWith(mockReservationId);
  });

  it("completes without error when release() returns released=false (idempotent no-op)", async () => {
    reservationService.release.mockResolvedValue({
      released: false,
      reservation: { ...mockReservationDoc, status: "released" },
    });

    const data: ReleaseReservationJobData = {
      reservationId: mockReservationId,
      orderId: mockOrderId,
      expiresAt: new Date().toISOString(),
    };

    await expect(
      processor.process(
        makeJob(
          RELEASE_RESERVATION_JOB_NAME,
          data as unknown as Record<string, unknown>,
        ),
      ),
    ).resolves.toBeUndefined();
    expect(reservationService.release).toHaveBeenCalledTimes(1);
  });

  it("re-throws errors from release() so failed jobs surface in the dead-letter queue", async () => {
    const boom = new Error("DB connection lost");
    reservationService.release.mockRejectedValue(boom);

    const data: ReleaseReservationJobData = {
      reservationId: mockReservationId,
      orderId: mockOrderId,
      expiresAt: new Date().toISOString(),
    };

    await expect(
      processor.process(
        makeJob(
          RELEASE_RESERVATION_JOB_NAME,
          data as unknown as Record<string, unknown>,
        ),
      ),
    ).rejects.toThrow(boom);
  });

  it("is a no-op for jobs with a different name", async () => {
    await processor.process(makeJob("some-other-job", {}));
    expect(reservationService.release).not.toHaveBeenCalled();
  });
});

// ─── SweepExpiredReservationsProcessor ───────────────────────────────────────

describe("SweepExpiredReservationsProcessor (Task 18.3)", () => {
  let processor: SweepExpiredReservationsProcessor;
  let reservationService: { release: jest.Mock };
  let reservationModel: { find: jest.Mock };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let inventoryQueue: Record<string, any>;

  async function buildProcessor(expiredDocs: unknown[] = []) {
    reservationService = { release: jest.fn() };
    reservationModel = {
      find: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(expiredDocs),
      }),
    };
    inventoryQueue = { add: jest.fn().mockResolvedValue({ id: "job" }) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SweepExpiredReservationsProcessor,
        { provide: ReservationService, useValue: reservationService },
        {
          provide: getModelToken(Reservation.name),
          useValue: reservationModel,
        },
        {
          provide: getQueueToken(QUEUE_NAMES.INVENTORY),
          useValue: inventoryQueue,
        },
      ],
    }).compile();

    // Suppress onModuleInit's queue.add call in test
    jest
      .spyOn(
        module.get<SweepExpiredReservationsProcessor>(
          SweepExpiredReservationsProcessor,
        ),
        "onModuleInit",
      )
      .mockResolvedValue();

    processor = module.get<SweepExpiredReservationsProcessor>(
      SweepExpiredReservationsProcessor,
    );
    return processor;
  }

  it("registers a repeatable schedule (every 60s) via upsertJobScheduler in onModuleInit()", async () => {
    reservationService = { release: jest.fn() };
    reservationModel = {
      find: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
    };
    const upsertJobScheduler = jest.fn().mockResolvedValue({});
    inventoryQueue = {
      add: jest.fn().mockResolvedValue({ id: "job" }),
      upsertJobScheduler,
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SweepExpiredReservationsProcessor,
        { provide: ReservationService, useValue: reservationService },
        {
          provide: getModelToken(Reservation.name),
          useValue: reservationModel,
        },
        {
          provide: getQueueToken(QUEUE_NAMES.INVENTORY),
          useValue: inventoryQueue,
        },
      ],
    }).compile();

    const p = module.get<SweepExpiredReservationsProcessor>(
      SweepExpiredReservationsProcessor,
    );
    await p.onModuleInit();

    expect(upsertJobScheduler).toHaveBeenCalledWith(
      SWEEP_EXPIRED_JOB_NAME,
      { every: 60_000 },
      { name: SWEEP_EXPIRED_JOB_NAME, data: {} },
    );
  });

  it("queries reservations with the correct filter: status=active, expiresAt < now", async () => {
    await buildProcessor([]);
    await processor.process(makeJob(SWEEP_EXPIRED_JOB_NAME));

    expect(reservationModel.find).toHaveBeenCalledTimes(1);
    const [filter] = reservationModel.find.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(filter["status"]).toBe("active");
    expect(filter["expiresAt"]).toMatchObject({ $lt: expect.any(Date) });
  });

  it("calls release() for each expired reservation", async () => {
    const doc1 = { ...mockReservationDoc, _id: new Types.ObjectId() };
    const doc2 = { ...mockReservationDoc, _id: new Types.ObjectId() };
    const releaseMock = jest
      .fn()
      .mockResolvedValue({ released: true, reservation: doc1 });

    // Build a fresh processor with the specific release mock
    const svc = { release: releaseMock };
    const model = {
      find: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue([doc1, doc2]),
      }),
    };
    const queue = { add: jest.fn() };
    const mod = await Test.createTestingModule({
      providers: [
        SweepExpiredReservationsProcessor,
        { provide: ReservationService, useValue: svc },
        { provide: getModelToken(Reservation.name), useValue: model },
        { provide: getQueueToken(QUEUE_NAMES.INVENTORY), useValue: queue },
      ],
    }).compile();
    jest
      .spyOn(
        mod.get<SweepExpiredReservationsProcessor>(
          SweepExpiredReservationsProcessor,
        ),
        "onModuleInit",
      )
      .mockResolvedValue();
    const p = mod.get<SweepExpiredReservationsProcessor>(
      SweepExpiredReservationsProcessor,
    );

    await p.process(makeJob(SWEEP_EXPIRED_JOB_NAME));

    expect(releaseMock).toHaveBeenCalledTimes(2);
    expect(releaseMock).toHaveBeenCalledWith(String(doc1._id));
    expect(releaseMock).toHaveBeenCalledWith(String(doc2._id));
  });

  it("continues the sweep when one document's release fails (per-doc catch)", async () => {
    const doc1 = { ...mockReservationDoc, _id: new Types.ObjectId() };
    const doc2 = { ...mockReservationDoc, _id: new Types.ObjectId() };

    const releaseMock = jest
      .fn()
      .mockRejectedValueOnce(new Error("transient error"))
      .mockResolvedValueOnce({ released: true, reservation: doc2 });

    const svc = { release: releaseMock };
    const model = {
      find: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue([doc1, doc2]),
      }),
    };
    const queue = { add: jest.fn() };
    const mod = await Test.createTestingModule({
      providers: [
        SweepExpiredReservationsProcessor,
        { provide: ReservationService, useValue: svc },
        { provide: getModelToken(Reservation.name), useValue: model },
        { provide: getQueueToken(QUEUE_NAMES.INVENTORY), useValue: queue },
      ],
    }).compile();
    jest
      .spyOn(
        mod.get<SweepExpiredReservationsProcessor>(
          SweepExpiredReservationsProcessor,
        ),
        "onModuleInit",
      )
      .mockResolvedValue();
    const p = mod.get<SweepExpiredReservationsProcessor>(
      SweepExpiredReservationsProcessor,
    );

    // Must NOT throw even though the first release failed
    await expect(
      p.process(makeJob(SWEEP_EXPIRED_JOB_NAME)),
    ).resolves.toBeUndefined();

    // Both docs were attempted
    expect(releaseMock).toHaveBeenCalledTimes(2);
  });

  it("is a no-op for jobs with a different name", async () => {
    await buildProcessor([]);
    await processor.process(makeJob("some-other-job"));
    expect(reservationModel.find).not.toHaveBeenCalled();
    expect(reservationService.release).not.toHaveBeenCalled();
  });
});

// ─── LowStockCheckProcessor ───────────────────────────────────────────────────

describe("LowStockCheckProcessor (Task 18.3)", () => {
  let processor: LowStockCheckProcessor;
  let stockLevelModel: { find: jest.Mock };
  let notificationsQueue: { add: jest.Mock };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let inventoryQueue: Record<string, any>;

  async function buildProcessor(levels: unknown[] = []) {
    stockLevelModel = {
      find: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(levels),
      }),
    };
    notificationsQueue = {
      add: jest.fn().mockResolvedValue({ id: "notif-job" }),
    };
    inventoryQueue = { add: jest.fn().mockResolvedValue({ id: "inv-job" }) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LowStockCheckProcessor,
        { provide: getModelToken(StockLevel.name), useValue: stockLevelModel },
        {
          provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
          useValue: notificationsQueue,
        },
        {
          provide: getQueueToken(QUEUE_NAMES.INVENTORY),
          useValue: inventoryQueue,
        },
      ],
    }).compile();

    // Suppress onModuleInit's queue.add in tests
    jest
      .spyOn(
        module.get<LowStockCheckProcessor>(LowStockCheckProcessor),
        "onModuleInit",
      )
      .mockResolvedValue();

    processor = module.get<LowStockCheckProcessor>(LowStockCheckProcessor);
    return processor;
  }

  it("registers a repeatable schedule (every 60min) via upsertJobScheduler in onModuleInit()", async () => {
    stockLevelModel = {
      find: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
    };
    notificationsQueue = { add: jest.fn().mockResolvedValue({ id: "notif" }) };
    const upsertJobScheduler = jest.fn().mockResolvedValue({});
    inventoryQueue = {
      add: jest.fn().mockResolvedValue({ id: "inv" }),
      upsertJobScheduler,
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LowStockCheckProcessor,
        { provide: getModelToken(StockLevel.name), useValue: stockLevelModel },
        {
          provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
          useValue: notificationsQueue,
        },
        {
          provide: getQueueToken(QUEUE_NAMES.INVENTORY),
          useValue: inventoryQueue,
        },
      ],
    }).compile();

    const p = module.get<LowStockCheckProcessor>(LowStockCheckProcessor);
    await p.onModuleInit();

    expect(upsertJobScheduler).toHaveBeenCalledWith(
      LOW_STOCK_CHECK_JOB_NAME,
      { every: 60 * 60_000 },
      { name: LOW_STOCK_CHECK_JOB_NAME, data: {} },
    );
  });

  it("queries only levels with a non-null lowStockThreshold", async () => {
    await buildProcessor([]);
    await processor.process(makeJob(LOW_STOCK_CHECK_JOB_NAME));

    expect(stockLevelModel.find).toHaveBeenCalledTimes(1);
    const [filter] = stockLevelModel.find.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(filter["lowStockThreshold"]).toEqual({ $ne: null });
  });

  it("enqueues a low_stock_alert notification when available < threshold", async () => {
    // onHand=5, reserved=2 → available=3; threshold=10 → breached
    const level = makeLevelDoc({
      onHand: 5,
      reserved: 2,
      lowStockThreshold: 10,
    });
    await buildProcessor([level]);

    await processor.process(makeJob(LOW_STOCK_CHECK_JOB_NAME));

    expect(notificationsQueue.add).toHaveBeenCalledTimes(1);
    const [jobName, data, opts] = notificationsQueue.add.mock.calls[0] as [
      string,
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(jobName).toBe(LOW_STOCK_ALERT_JOB_NAME);
    expect(data["templateType"]).toBe("low_stock_alert");
    expect(data["storeId"]).toBe(String(level.storeId));
    expect(data["variantId"]).toBe(String(level.variantId));
    expect(data["available"]).toBe(3); // 5 - 2
    expect(data["lowStockThreshold"]).toBe(10);
    expect(opts["jobId"]).toBe(
      `${LOW_STOCK_ALERT_JOB_NAME}:${String(level.storeId)}:${String(level.variantId)}`,
    );
    expect(opts["removeOnComplete"]).toBe(true);
  });

  it("does NOT enqueue an alert when available >= threshold", async () => {
    // onHand=20, reserved=2 → available=18; threshold=10 → healthy
    const level = makeLevelDoc({
      onHand: 20,
      reserved: 2,
      lowStockThreshold: 10,
    });
    await buildProcessor([level]);

    await processor.process(makeJob(LOW_STOCK_CHECK_JOB_NAME));

    expect(notificationsQueue.add).not.toHaveBeenCalled();
  });

  it("skips levels with null threshold (defensive — filter handles this, but just in case)", async () => {
    // The model filter with $ne: null should exclude these, but we confirm
    // the processor would skip a null-threshold level even if one leaked through.
    const level = makeLevelDoc({ lowStockThreshold: null });
    // We override the model to return a null-threshold doc anyway
    stockLevelModel = {
      find: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue([level]),
      }),
    };
    notificationsQueue = { add: jest.fn() };
    inventoryQueue = { add: jest.fn().mockResolvedValue({ id: "inv" }) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LowStockCheckProcessor,
        { provide: getModelToken(StockLevel.name), useValue: stockLevelModel },
        {
          provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
          useValue: notificationsQueue,
        },
        {
          provide: getQueueToken(QUEUE_NAMES.INVENTORY),
          useValue: inventoryQueue,
        },
      ],
    }).compile();

    jest
      .spyOn(
        module.get<LowStockCheckProcessor>(LowStockCheckProcessor),
        "onModuleInit",
      )
      .mockResolvedValue();
    processor = module.get<LowStockCheckProcessor>(LowStockCheckProcessor);

    // available = 5-2=3, threshold=null → available(3) >= null is falsy so no alert
    await processor.process(makeJob(LOW_STOCK_CHECK_JOB_NAME));

    // null threshold means 3 >= null is false (NaN comparison), so no alert
    expect(notificationsQueue.add).not.toHaveBeenCalled();
  });

  it("enqueues alerts only for breached levels among a mixed set", async () => {
    const breached = makeLevelDoc({
      onHand: 3,
      reserved: 1,
      lowStockThreshold: 10,
    }); // available=2
    const healthy = makeLevelDoc({
      onHand: 20,
      reserved: 1,
      lowStockThreshold: 10,
    }); // available=19
    const alsoBreached = makeLevelDoc({
      onHand: 1,
      reserved: 0,
      lowStockThreshold: 5,
      storeId: new Types.ObjectId(),
      variantId: new Types.ObjectId(),
    }); // available=1 < 5

    await buildProcessor([breached, healthy, alsoBreached]);

    await processor.process(makeJob(LOW_STOCK_CHECK_JOB_NAME));

    expect(notificationsQueue.add).toHaveBeenCalledTimes(2);
    const calledJobIds = notificationsQueue.add.mock.calls.map(
      (c) => (c[2] as Record<string, unknown>)["jobId"],
    );
    expect(calledJobIds).toContain(
      `${LOW_STOCK_ALERT_JOB_NAME}:${String(breached.storeId)}:${String(breached.variantId)}`,
    );
    expect(calledJobIds).toContain(
      `${LOW_STOCK_ALERT_JOB_NAME}:${String(alsoBreached.storeId)}:${String(alsoBreached.variantId)}`,
    );
  });

  it("continues checking remaining levels when a notification enqueue fails (fire-and-forget)", async () => {
    const level1 = makeLevelDoc({
      onHand: 1,
      reserved: 0,
      lowStockThreshold: 5,
    });
    const level2 = makeLevelDoc({
      onHand: 1,
      reserved: 0,
      lowStockThreshold: 5,
      storeId: new Types.ObjectId(),
      variantId: new Types.ObjectId(),
    });
    await buildProcessor([level1, level2]);

    // First enqueue fails; second succeeds
    notificationsQueue.add
      .mockRejectedValueOnce(new Error("Redis down"))
      .mockResolvedValueOnce({ id: "job-2" });

    await expect(
      processor.process(makeJob(LOW_STOCK_CHECK_JOB_NAME)),
    ).resolves.toBeUndefined();

    // Both were attempted despite the first failure
    expect(notificationsQueue.add).toHaveBeenCalledTimes(2);
  });

  it("is a no-op for jobs with a different name", async () => {
    await buildProcessor([]);
    await processor.process(makeJob("unrelated-job"));
    expect(stockLevelModel.find).not.toHaveBeenCalled();
    expect(notificationsQueue.add).not.toHaveBeenCalled();
  });
});
