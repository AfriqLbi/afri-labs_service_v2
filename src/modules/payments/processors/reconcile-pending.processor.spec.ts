/**
 * Unit tests for ReconcilePendingProcessor (Task 23.6).
 *
 * Requirements: 32.1 (repeatable job registered on init),
 *               32.2 (queries stale initiated/pending payments),
 *               32.3 (verify → update status → commit/notify).
 *
 * All external dependencies (Mongoose model, provider registry,
 * ReservationService, BullMQ queues) are mocked — no live MongoDB or Redis.
 * Pattern mirrors process-webhook.processor.spec.ts.
 */

import "reflect-metadata";
import { Test, TestingModule } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { getQueueToken } from "@nestjs/bullmq";
import { ConflictException } from "@nestjs/common";
import { Types } from "mongoose";
import { Job } from "bullmq";

import {
  ReconcilePendingProcessor,
  RECONCILE_PENDING_JOB_NAME,
} from "./reconcile-pending.processor";
import {
  ORDER_PAID_JOB_NAME,
  PAYMENT_FAILED_JOB_NAME,
} from "./process-webhook.processor";
import { Payment } from "../schemas/payment.schema";
import { PAYMENT_PROVIDER_REGISTRY } from "../payment-provider.registry";
import { ReservationService } from "../../inventory/reservation.service";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";

// ─── Fixture helpers ──────────────────────────────────────────────────────────

const orderId = new Types.ObjectId();
const storeId = new Types.ObjectId();
const countryId = new Types.ObjectId();

function makePaymentDoc(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: new Types.ObjectId(),
    orderId,
    storeId,
    countryId,
    reference: `pay_ref_${Math.random().toString(36).slice(2)}`,
    idempotencyKey: `ik_${Math.random().toString(36).slice(2)}`,
    provider: "paystack",
    status: "pending",
    amountMinorUnits: 150_000,
    currency: "NGN",
    webhookEvents: [],
    ...overrides,
  };
}

function makeJob(name: string, data: Record<string, unknown> = {}): Job {
  return { id: "job-1", name, data } as unknown as Job;
}

function chain(value: unknown): { exec: jest.Mock } {
  return { exec: jest.fn().mockResolvedValue(value) };
}

// ─── Harness ─────────────────────────────────────────────────────────────────

interface Harness {
  processor: ReconcilePendingProcessor;
  paymentModel: {
    find: jest.Mock;
    findByIdAndUpdate: jest.Mock;
  };
  registry: Map<string, { verify: jest.Mock }>;
  reservationService: { commit: jest.Mock };
  paymentsQueue: { add: jest.Mock };
  notificationsQueue: { add: jest.Mock };
}

async function buildHarness(
  options: {
    payments?: unknown[];
    verifyResult?: {
      reference: string;
      status: string;
      amountMinorUnits: number;
      currency: string;
    };
    commitImpl?: () => Promise<unknown>;
    registryProviders?: string[];
  } = {},
): Promise<Harness> {
  const payments = options.payments ?? [];

  const paymentModel = {
    find: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(payments) }),
    findByIdAndUpdate: jest.fn().mockReturnValue(chain(null)),
  };

  const mockProvider = {
    verify: jest.fn().mockResolvedValue(
      options.verifyResult ?? {
        reference: "pay_ref_test",
        status: "pending",
        amountMinorUnits: 150_000,
        currency: "NGN",
      },
    ),
  };

  const registry = new Map<string, { verify: jest.Mock }>([
    ["paystack", mockProvider],
    ["flutterwave", mockProvider],
    ["stripe", mockProvider],
  ]);

  const reservationService = {
    commit: jest.fn(
      options.commitImpl ??
        (async () => ({ orderStatus: "confirmed", committed: [] })),
    ),
  };

  const paymentsQueue = {
    add: jest.fn().mockResolvedValue({ id: "q-job-1" }),
  };
  const notificationsQueue = {
    add: jest.fn().mockResolvedValue({ id: "n-job-1" }),
  };

  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      ReconcilePendingProcessor,
      { provide: getModelToken(Payment.name), useValue: paymentModel },
      { provide: PAYMENT_PROVIDER_REGISTRY, useValue: registry },
      { provide: ReservationService, useValue: reservationService },
      { provide: getQueueToken(QUEUE_NAMES.PAYMENTS), useValue: paymentsQueue },
      {
        provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
        useValue: notificationsQueue,
      },
    ],
  }).compile();

  return {
    processor: moduleRef.get<ReconcilePendingProcessor>(
      ReconcilePendingProcessor,
    ),
    paymentModel,
    registry,
    reservationService,
    paymentsQueue,
    notificationsQueue,
  };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("ReconcilePendingProcessor", () => {
  // ── 32.1 — Repeatable job registration ──────────────────────────────────────

  describe("onModuleInit", () => {
    it("registers a repeatable reconcile-pending job via upsertJobScheduler", async () => {
      const h = await buildHarness();

      // Attach the upsertJobScheduler spy directly to the queue mock
      const upsertJobScheduler = jest.fn().mockResolvedValue(undefined);
      (
        h.paymentsQueue as unknown as { upsertJobScheduler: jest.Mock }
      ).upsertJobScheduler = upsertJobScheduler;

      await h.processor.onModuleInit();

      expect(upsertJobScheduler).toHaveBeenCalledWith(
        RECONCILE_PENDING_JOB_NAME,
        { every: 600_000 },
        { name: RECONCILE_PENDING_JOB_NAME, data: {} },
      );
    });

    it("does not throw when upsertJobScheduler is unavailable (test environment)", async () => {
      const h = await buildHarness();

      // paymentsQueue mock does not have upsertJobScheduler — should not throw
      await expect(h.processor.onModuleInit()).resolves.toBeUndefined();
    });
  });

  // ── Routing ─────────────────────────────────────────────────────────────────

  describe("process — job routing", () => {
    it("ignores jobs with names other than reconcile-pending", async () => {
      const h = await buildHarness();

      await h.processor.process(makeJob("process-webhook", {}));

      expect(h.paymentModel.find).not.toHaveBeenCalled();
    });

    it("runs the sweep for the reconcile-pending job name", async () => {
      const h = await buildHarness({ payments: [] });

      await h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME));

      expect(h.paymentModel.find).toHaveBeenCalledTimes(1);
    });
  });

  // ── 32.2 — Stale payment query ───────────────────────────────────────────────

  describe("process — stale payment query (Requirement 32.2)", () => {
    it("queries payments with status initiated or pending and createdAt < threshold", async () => {
      const h = await buildHarness({ payments: [] });
      const beforeCall = Date.now();

      await h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME));

      const afterCall = Date.now();
      const [filter] = h.paymentModel.find.mock.calls[0] as [
        Record<string, unknown>,
      ];

      // Status filter
      expect(filter.status).toEqual({ $in: ["initiated", "pending"] });

      // createdAt threshold must be between (now - 10min - epsilon) and (now - 10min + epsilon)
      const thresholdDate = (filter.createdAt as { $lt: Date }).$lt;
      expect(thresholdDate).toBeInstanceOf(Date);
      const thresholdMs = thresholdDate.getTime();
      const expectedMin = beforeCall - 10 * 60 * 1000;
      const expectedMax = afterCall - 10 * 60 * 1000;
      expect(thresholdMs).toBeGreaterThanOrEqual(expectedMin);
      expect(thresholdMs).toBeLessThanOrEqual(expectedMax);
    });

    it("does nothing when no stale payments are found", async () => {
      const h = await buildHarness({ payments: [] });

      await expect(
        h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME)),
      ).resolves.toBeUndefined();

      expect(h.reservationService.commit).not.toHaveBeenCalled();
      expect(h.notificationsQueue.add).not.toHaveBeenCalled();
    });
  });

  // ── 32.3 — Verification and resolution ──────────────────────────────────────

  describe("process — reconcile a succeeded payment (Requirement 32.3)", () => {
    it("calls provider.verify with the payment reference", async () => {
      const payment = makePaymentDoc({
        status: "pending",
        provider: "paystack",
      });
      const h = await buildHarness({
        payments: [payment],
        verifyResult: {
          reference: payment.reference as string,
          status: "succeeded",
          amountMinorUnits: 150_000,
          currency: "NGN",
        },
      });

      await h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME));

      expect(h.registry.get("paystack")?.verify).toHaveBeenCalledWith(
        payment.reference,
      );
    });

    it("updates Payment status to succeeded via $set", async () => {
      const payment = makePaymentDoc({ status: "pending" });
      const h = await buildHarness({
        payments: [payment],
        verifyResult: {
          reference: payment.reference as string,
          status: "succeeded",
          amountMinorUnits: 150_000,
          currency: "NGN",
        },
      });

      await h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME));

      expect(h.paymentModel.findByIdAndUpdate).toHaveBeenCalledWith(
        (payment as { _id: Types.ObjectId })._id,
        { $set: { status: "succeeded" } },
        { new: true },
      );
    });

    it("calls ReservationService.commit with the orderId on succeeded", async () => {
      const payment = makePaymentDoc({ status: "pending" });
      const h = await buildHarness({
        payments: [payment],
        verifyResult: {
          reference: payment.reference as string,
          status: "succeeded",
          amountMinorUnits: 150_000,
          currency: "NGN",
        },
      });

      await h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME));

      expect(h.reservationService.commit).toHaveBeenCalledWith(String(orderId));
    });

    it("enqueues order_paid notification on succeeded", async () => {
      const payment = makePaymentDoc({ status: "pending" });
      const h = await buildHarness({
        payments: [payment],
        verifyResult: {
          reference: payment.reference as string,
          status: "succeeded",
          amountMinorUnits: 150_000,
          currency: "NGN",
        },
      });

      await h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME));

      expect(h.notificationsQueue.add).toHaveBeenCalledWith(
        ORDER_PAID_JOB_NAME,
        expect.objectContaining({ templateType: ORDER_PAID_JOB_NAME }),
        expect.objectContaining({
          jobId: `${ORDER_PAID_JOB_NAME}:${String(orderId)}`,
        }),
      );
    });
  });

  describe("process — reconcile a failed payment (Requirement 32.3)", () => {
    it("updates Payment status to failed via $set", async () => {
      const payment = makePaymentDoc({ status: "initiated" });
      const h = await buildHarness({
        payments: [payment],
        verifyResult: {
          reference: payment.reference as string,
          status: "failed",
          amountMinorUnits: 150_000,
          currency: "NGN",
        },
      });

      await h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME));

      expect(h.paymentModel.findByIdAndUpdate).toHaveBeenCalledWith(
        (payment as { _id: Types.ObjectId })._id,
        { $set: { status: "failed" } },
        { new: true },
      );
    });

    it("does not call commit on failed", async () => {
      const payment = makePaymentDoc({ status: "pending" });
      const h = await buildHarness({
        payments: [payment],
        verifyResult: {
          reference: payment.reference as string,
          status: "failed",
          amountMinorUnits: 150_000,
          currency: "NGN",
        },
      });

      await h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME));

      expect(h.reservationService.commit).not.toHaveBeenCalled();
    });

    it("enqueues payment_failed notification on failed", async () => {
      const payment = makePaymentDoc({ status: "pending" });
      const h = await buildHarness({
        payments: [payment],
        verifyResult: {
          reference: payment.reference as string,
          status: "failed",
          amountMinorUnits: 150_000,
          currency: "NGN",
        },
      });

      await h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME));

      expect(h.notificationsQueue.add).toHaveBeenCalledWith(
        PAYMENT_FAILED_JOB_NAME,
        expect.objectContaining({ templateType: PAYMENT_FAILED_JOB_NAME }),
        expect.objectContaining({
          jobId: `${PAYMENT_FAILED_JOB_NAME}:${String(orderId)}`,
        }),
      );
    });
  });

  describe("process — still-pending from provider", () => {
    it("skips update when provider still returns pending", async () => {
      const payment = makePaymentDoc({ status: "pending" });
      const h = await buildHarness({
        payments: [payment],
        verifyResult: {
          reference: payment.reference as string,
          status: "pending",
          amountMinorUnits: 150_000,
          currency: "NGN",
        },
      });

      await h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME));

      expect(h.paymentModel.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(h.reservationService.commit).not.toHaveBeenCalled();
      expect(h.notificationsQueue.add).not.toHaveBeenCalled();
    });
  });

  // ── Error isolation ──────────────────────────────────────────────────────────

  describe("process — per-payment error isolation", () => {
    it("continues processing remaining payments when one throws", async () => {
      const failingPayment = makePaymentDoc({
        reference: "pay_fail",
        provider: "paystack",
      });
      const goodPayment = makePaymentDoc({
        reference: "pay_ok",
        provider: "paystack",
      });

      const h = await buildHarness({ payments: [failingPayment, goodPayment] });

      // Make verify fail only for the first reference
      const mockProvider = h.registry.get("paystack")!;
      let callCount = 0;
      mockProvider.verify.mockImplementation(async () => {
        callCount++;
        if (callCount === 1) throw new Error("Gateway timeout");
        return {
          reference: "pay_ok",
          status: "succeeded",
          amountMinorUnits: 150_000,
          currency: "NGN",
        };
      });

      // Should not throw — errors are caught per-payment
      await expect(
        h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME)),
      ).resolves.toBeUndefined();

      // The second payment should still have been processed
      expect(h.paymentModel.findByIdAndUpdate).toHaveBeenCalledTimes(1);
      expect(h.reservationService.commit).toHaveBeenCalledTimes(1);
    });

    it("swallows benign ConflictException from commit and continues", async () => {
      const payment = makePaymentDoc({ status: "pending" });
      const h = await buildHarness({
        payments: [payment],
        verifyResult: {
          reference: payment.reference as string,
          status: "succeeded",
          amountMinorUnits: 150_000,
          currency: "NGN",
        },
        commitImpl: async () => {
          throw new ConflictException("order already confirmed");
        },
      });

      // Benign ConflictException must not bubble out of process()
      await expect(
        h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME)),
      ).resolves.toBeUndefined();
    });

    it("rethrows non-ConflictException commit errors (caught at per-payment level)", async () => {
      const payment = makePaymentDoc({ status: "pending" });
      const h = await buildHarness({
        payments: [payment],
        verifyResult: {
          reference: payment.reference as string,
          status: "succeeded",
          amountMinorUnits: 150_000,
          currency: "NGN",
        },
        commitImpl: async () => {
          throw new Error("Database connection lost");
        },
      });

      // The error is caught by the per-payment try/catch — sweep itself resolves
      await expect(
        h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME)),
      ).resolves.toBeUndefined();

      // Notifications queue should not have been called because commit threw
      expect(h.notificationsQueue.add).not.toHaveBeenCalled();
    });

    it("skips payment when no provider is registered for its gateway", async () => {
      const payment = makePaymentDoc({
        status: "pending",
        provider: "unknown_gateway",
      });
      const h = await buildHarness({ payments: [payment] });

      await expect(
        h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME)),
      ).resolves.toBeUndefined();

      // No verify call should have been made
      h.registry.forEach((p) => {
        expect(p.verify).not.toHaveBeenCalled();
      });
      expect(h.paymentModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });
  });

  // ── Notification fire-and-forget ─────────────────────────────────────────────

  describe("process — notification fire-and-forget", () => {
    it("swallows notification queue errors on succeeded", async () => {
      const payment = makePaymentDoc({ status: "pending" });
      const h = await buildHarness({
        payments: [payment],
        verifyResult: {
          reference: payment.reference as string,
          status: "succeeded",
          amountMinorUnits: 150_000,
          currency: "NGN",
        },
      });

      h.notificationsQueue.add.mockRejectedValue(new Error("Redis down"));

      // Queue failure must not throw
      await expect(
        h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME)),
      ).resolves.toBeUndefined();
    });

    it("swallows notification queue errors on failed", async () => {
      const payment = makePaymentDoc({ status: "pending" });
      const h = await buildHarness({
        payments: [payment],
        verifyResult: {
          reference: payment.reference as string,
          status: "failed",
          amountMinorUnits: 150_000,
          currency: "NGN",
        },
      });

      h.notificationsQueue.add.mockRejectedValue(new Error("Redis down"));

      await expect(
        h.processor.process(makeJob(RECONCILE_PENDING_JOB_NAME)),
      ).resolves.toBeUndefined();
    });
  });
});
