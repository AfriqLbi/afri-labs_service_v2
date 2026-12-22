/**
 * Unit tests for ProcessWebhookProcessor (Task 23.4).
 *
 * Requirements: 30.4, 22.1–22.3 (commit delegation), 29.3 (status update),
 * 5.5 (audit enqueue), 40.4 (errors stay visible).
 *
 * All external dependencies (Mongoose models, ReservationService,
 * AuditService, BullMQ queues) are mocked with jest.fn() — no live MongoDB
 * or Redis required. Pattern mirrors reservation.service.spec.ts and
 * inventory-processors.spec.ts.
 */

import { EventEmitter2 } from "@nestjs/event-emitter";
import "reflect-metadata";
import { Test, TestingModule } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { getQueueToken } from "@nestjs/bullmq";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { Types } from "mongoose";
import { Job } from "bullmq";

import {
  ProcessWebhookProcessor,
  ProcessWebhookJobData,
  ORDER_PAID_JOB_NAME,
  PAYMENT_FAILED_JOB_NAME,
} from "./process-webhook.processor";
import { PROCESS_WEBHOOK_JOB_NAME } from "../payments-webhook.controller";
import { Payment } from "../schemas/payment.schema";
import { Order } from "../../orders/schemas/order.schema";
import { User } from "../../auth/schemas/user.schema";
import { ReservationService } from "../../inventory/reservation.service";
import { AuditService } from "../../../core/audit/audit.service";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import { ErrorCode } from "../../../shared/types/error-codes";
import { CustomRequestsService } from "../../custom-requests/custom-requests.service";

// ─── Fixture ids ──────────────────────────────────────────────────────────────

const paymentId = new Types.ObjectId();
const orderId = new Types.ObjectId();
const storeId = new Types.ObjectId();
const countryId = new Types.ObjectId();
const customerId = new Types.ObjectId();
const orderIdHex = String(orderId);

const reference = "pay_ref_123";
const eventType = "charge.success";

function makeJob(name: string, data: Record<string, unknown> | undefined): Job {
  return { id: "job-1", name, data } as unknown as Job;
}

function succeededData(
  overrides: Record<string, unknown> = {},
): ProcessWebhookJobData {
  return {
    provider: "paystack",
    eventType,
    reference,
    status: "succeeded",
    amountMinorUnits: 150000,
    currency: "NGN",
    event: {
      event: eventType,
      reference,
      status: "succeeded",
      amountMinorUnits: 150000,
      currency: "NGN",
      metadata: {},
    },
    ...overrides,
  } as ProcessWebhookJobData;
}

function makePaymentDoc(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: paymentId,
    orderId,
    storeId,
    countryId,
    reference,
    idempotencyKey: reference,
    provider: "paystack",
    status: "initiated",
    webhookEvents: [],
    ...overrides,
  };
}

function makeOrderDoc(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: orderId,
    guestEmail: "guest@example.com",
    customerId,
    status: "paid",
    orderNumber: "LAG-20250115-0001",
    currency: "NGN",
    total: 150000,
    ...overrides,
  };
}

// ─── Harness ─────────────────────────────────────────────────────────────────

interface Harness {
  processor: ProcessWebhookProcessor;
  paymentModel: {
    findOne: jest.Mock;
    findOneAndUpdate: jest.Mock;
  };
  orderModel: { findById: jest.Mock };
  userModel: { findById: jest.Mock };
  reservationService: { commit: jest.Mock };
  auditService: { enqueue: jest.Mock };
  notificationsQueue: { add: jest.Mock };
  productionQueue: { add: jest.Mock };
  customRequestsService: { lock: jest.Mock };
}

function chain(value: unknown): { exec: jest.Mock } {
  return { exec: jest.fn().mockResolvedValue(value) };
}

async function buildHarness(
  overrides: {
    paymentDoc?: unknown;
    updatedPaymentDoc?: unknown;
    orderDoc?: unknown;
    userDoc?: unknown;
    commitImpl?: (orderId: string) => Promise<unknown>;
  } = {},
): Promise<Harness> {
  const paymentModel = {
    findOne: jest
      .fn()
      .mockReturnValue(chain(overrides.paymentDoc ?? makePaymentDoc())),
    findOneAndUpdate: jest
      .fn()
      .mockReturnValue(
        chain(
          overrides.updatedPaymentDoc ??
            makePaymentDoc({ status: "succeeded" }),
        ),
      ),
  };
  const orderModel = {
    findById: jest
      .fn()
      .mockReturnValue(chain(overrides.orderDoc ?? makeOrderDoc())),
  };
  const userModel = {
    findById: jest
      .fn()
      .mockReturnValue(
        chain(
          overrides.userDoc ?? { _id: customerId, email: "buyer@example.com" },
        ),
      ),
  };
  const reservationService = {
    commit: jest.fn(
      overrides.commitImpl ??
        (async () => ({ orderStatus: "confirmed", committed: [] })),
    ),
  };
  const auditService = { enqueue: jest.fn() };
  const notificationsQueue = {
    add: jest.fn().mockResolvedValue({ id: "notif-job" }),
  };
  const productionQueue = {
    add: jest.fn().mockResolvedValue({ id: "prod-job" }),
  };
  const customRequestsService = {
    lock: jest.fn().mockResolvedValue(undefined),
  };

  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      ProcessWebhookProcessor,
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },      { provide: getModelToken(Payment.name), useValue: paymentModel },
      { provide: getModelToken(Order.name), useValue: orderModel },
      { provide: getModelToken(User.name), useValue: userModel },
      { provide: ReservationService, useValue: reservationService },
      { provide: AuditService, useValue: auditService },
      {
        provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
        useValue: notificationsQueue,
      },
      {
        provide: getQueueToken(QUEUE_NAMES.PRODUCTION),
        useValue: productionQueue,
      },
      { provide: CustomRequestsService, useValue: customRequestsService },
    ],
  }).compile();

  return {
    processor: moduleRef.get<ProcessWebhookProcessor>(ProcessWebhookProcessor),
    paymentModel,
    orderModel,
    userModel,
    reservationService,
    auditService,
    notificationsQueue,
    productionQueue,
    customRequestsService,
  };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("ProcessWebhookProcessor (Task 23.4)", () => {
  it("is a no-op for job names other than process-webhook", async () => {
    const h = await buildHarness();

    await h.processor.process(makeJob("reconcile-pending", {}));

    expect(h.paymentModel.findOne).not.toHaveBeenCalled();
    expect(h.paymentModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(h.reservationService.commit).not.toHaveBeenCalled();
    expect(h.notificationsQueue.add).not.toHaveBeenCalled();
    expect(h.auditService.enqueue).not.toHaveBeenCalled();
  });

  it("throws BadRequest for job data missing a reference", async () => {
    const h = await buildHarness();

    await expect(
      h.processor.process(makeJob(PROCESS_WEBHOOK_JOB_NAME, {})),
    ).rejects.toThrow(BadRequestException);
    expect(h.paymentModel.findOne).not.toHaveBeenCalled();
  });

  it("throws NotFoundException when no Payment matches the reference", async () => {
    const h = await buildHarness();
    // Both the reference and idempotencyKey lookups resolve null.
    h.paymentModel.findOne.mockReturnValue(chain(null));

    await expect(
      h.processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          succeededData() as unknown as Record<string, unknown>,
        ),
      ),
    ).rejects.toThrow(NotFoundException);

    expect(h.paymentModel.findOne).toHaveBeenCalledTimes(2);
    expect(h.paymentModel.findOne).toHaveBeenNthCalledWith(1, {
      reference,
    });
    expect(h.paymentModel.findOne).toHaveBeenNthCalledWith(2, {
      idempotencyKey: reference,
    });
    expect(h.paymentModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(h.reservationService.commit).not.toHaveBeenCalled();
    expect(h.notificationsQueue.add).not.toHaveBeenCalled();
    expect(h.auditService.enqueue).not.toHaveBeenCalled();
  });

  describe("succeeded event", () => {
    it("appends the raw event, sets status, commits stock, enqueues order_paid, and audits", async () => {
      const h = await buildHarness();

      await h.processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          succeededData() as unknown as Record<string, unknown>,
        ),
      );

      // Atomic append-only push + status $set on the Payment document
      expect(h.paymentModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter, update, opts] = h.paymentModel.findOneAndUpdate.mock
        .calls[0] as unknown as [
        Record<string, unknown>,
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      expect(String(filter["_id"])).toBe(String(paymentId));
      expect(update["$push"]).toEqual({
        webhookEvents: succeededData().event,
      });
      expect(update["$set"]).toEqual({ status: "succeeded" });
      expect(opts["new"]).toBe(true);

      // Stock-commit transaction delegated to ReservationService
      expect(h.reservationService.commit).toHaveBeenCalledTimes(1);
      expect(h.reservationService.commit).toHaveBeenCalledWith(orderIdHex);

      // order_paid notification enqueued with the guest recipient
      expect(h.notificationsQueue.add).toHaveBeenCalledTimes(1);
      const [jobName, payload, addOpts] = h.notificationsQueue.add.mock
        .calls[0] as unknown as [
        string,
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      expect(jobName).toBe(ORDER_PAID_JOB_NAME);
      expect(payload["templateType"]).toBe(ORDER_PAID_JOB_NAME);
      expect(payload["recipientEmail"]).toBe("guest@example.com");
      expect(h.userModel.findById).not.toHaveBeenCalled();
      const data = payload["data"] as Record<string, unknown>;
      expect(data["orderId"]).toBe(orderIdHex);
      expect(data["reference"]).toBe(reference);
      expect(data["amountMinorUnits"]).toBe(150000);
      expect(data["currency"]).toBe("NGN");
      expect(addOpts["jobId"]).toBe(`${ORDER_PAID_JOB_NAME}:${orderIdHex}`);
      expect(addOpts["removeOnComplete"]).toBe(true);

      // Audit trail for the webhook receipt (Requirement 5.5)
      expect(h.auditService.enqueue).toHaveBeenCalledTimes(1);
      const auditPayload = h.auditService.enqueue.mock.calls[0][0] as Record<
        string,
        unknown
      >;
      expect(auditPayload["entity"]).toBe("Payment");
      expect(auditPayload["entityId"]).toBe(String(paymentId));
      expect(auditPayload["action"]).toBe("payment_webhook_received");
      expect(auditPayload["actorId"]).toBe("system");
      expect(auditPayload["storeId"]).toBe(String(storeId));
      expect(auditPayload["countryId"]).toBe(String(countryId));
      expect(auditPayload["after"]).toEqual({
        status: "succeeded",
        reference,
      });
    });

    it("resolves the recipient from the User document for customer orders", async () => {
      const h = await buildHarness({
        orderDoc: makeOrderDoc({ guestEmail: null, customerId }),
      });

      await h.processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          succeededData() as unknown as Record<string, unknown>,
        ),
      );

      expect(h.userModel.findById).toHaveBeenCalledTimes(1);
      expect(String(h.userModel.findById.mock.calls[0][0])).toBe(
        String(customerId),
      );
      const [, payload] = h.notificationsQueue.add.mock.calls[0] as unknown as [
        string,
        Record<string, unknown>,
      ];
      expect(payload["recipientEmail"]).toBe("buyer@example.com");
    });

    it("skips the notification enqueue (but not the commit) when no recipient resolves", async () => {
      const h = await buildHarness({
        orderDoc: makeOrderDoc({ guestEmail: null, customerId: null }),
      });

      await h.processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          succeededData() as unknown as Record<string, unknown>,
        ),
      );

      expect(h.reservationService.commit).toHaveBeenCalledTimes(1);
      expect(h.userModel.findById).not.toHaveBeenCalled();
      expect(h.notificationsQueue.add).not.toHaveBeenCalled();
    });

    it("rethrows a genuine commit conflict when the order is not confirmed", async () => {
      const conflict = new ConflictException({
        code: ErrorCode.ORDER_VERSION_CONFLICT,
        message: "stale version",
      });
      const h = await buildHarness({
        orderDoc: makeOrderDoc({ status: "paid" }),
        commitImpl: async () => {
          throw conflict;
        },
      });

      await expect(
        h.processor.process(
          makeJob(
            PROCESS_WEBHOOK_JOB_NAME,
            succeededData() as unknown as Record<string, unknown>,
          ),
        ),
      ).rejects.toBe(conflict);

      expect(h.notificationsQueue.add).not.toHaveBeenCalled();
    });

    it("swallows the commit conflict when the order is already confirmed", async () => {
      const h = await buildHarness({
        orderDoc: makeOrderDoc({ status: "confirmed" }),
        commitImpl: async () => {
          throw new ConflictException({
            code: ErrorCode.ORDER_VERSION_CONFLICT,
            message: "stale version",
          });
        },
      });

      await expect(
        h.processor.process(
          makeJob(
            PROCESS_WEBHOOK_JOB_NAME,
            succeededData() as unknown as Record<string, unknown>,
          ),
        ),
      ).resolves.toBeUndefined();

      expect(h.reservationService.commit).toHaveBeenCalledTimes(1);
      expect(h.notificationsQueue.add).toHaveBeenCalledTimes(1);
    });
  });

  describe("failed event", () => {
    it("sets status failed, enqueues payment_failed, and never commits stock", async () => {
      const h = await buildHarness();

      await h.processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          succeededData({
            status: "failed",
            event: {
              event: "charge.failed",
              reference,
              status: "failed",
              amountMinorUnits: 150000,
              currency: "NGN",
              metadata: {},
            },
          }) as unknown as Record<string, unknown>,
        ),
      );

      const [, update] = h.paymentModel.findOneAndUpdate.mock
        .calls[0] as unknown as [
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      expect(update["$set"]).toEqual({ status: "failed" });

      expect(h.reservationService.commit).not.toHaveBeenCalled();
      expect(h.notificationsQueue.add).toHaveBeenCalledTimes(1);
      const [jobName, payload, addOpts] = h.notificationsQueue.add.mock
        .calls[0] as unknown as [
        string,
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      expect(jobName).toBe(PAYMENT_FAILED_JOB_NAME);
      expect(payload["templateType"]).toBe(PAYMENT_FAILED_JOB_NAME);
      expect(addOpts["jobId"]).toBe(`${PAYMENT_FAILED_JOB_NAME}:${orderIdHex}`);
    });
  });

  describe("disputed and unmapped statuses", () => {
    it("persists status disputed without committing or notifying", async () => {
      const h = await buildHarness();

      await h.processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          succeededData({ status: "disputed" }) as unknown as Record<
            string,
            unknown
          >,
        ),
      );

      const [, update] = h.paymentModel.findOneAndUpdate.mock
        .calls[0] as unknown as [
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      expect(update["$set"]).toEqual({ status: "disputed" });
      expect(h.reservationService.commit).not.toHaveBeenCalled();
      expect(h.notificationsQueue.add).not.toHaveBeenCalled();
      expect(h.auditService.enqueue).toHaveBeenCalledTimes(1);
    });

    it("parks unmapped statuses as pending", async () => {
      const h = await buildHarness();

      await h.processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          succeededData({ status: "processing" }) as unknown as Record<
            string,
            unknown
          >,
        ),
      );

      const [, update] = h.paymentModel.findOneAndUpdate.mock
        .calls[0] as unknown as [
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      expect(update["$set"]).toEqual({ status: "pending" });
    });
  });

  describe("duplicate delivery idempotency", () => {
    it("performs no status write, commit, or notification enqueue when the event is already recorded", async () => {
      const recordedEvent = {
        event: eventType,
        reference,
        status: "succeeded",
        amountMinorUnits: 150000,
        currency: "NGN",
        metadata: {},
      };
      const h = await buildHarness({
        paymentDoc: makePaymentDoc({
          status: "succeeded",
          webhookEvents: [recordedEvent],
        }),
      });

      await h.processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          succeededData() as unknown as Record<string, unknown>,
        ),
      );

      expect(h.paymentModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(h.reservationService.commit).not.toHaveBeenCalled();
      expect(h.notificationsQueue.add).not.toHaveBeenCalled();
      expect(h.orderModel.findById).not.toHaveBeenCalled();
      // The audit receipt is still emitted — it only records delivery.
      expect(h.auditService.enqueue).toHaveBeenCalledTimes(1);
    });

    it("treats recorded events with a different eventType as new deliveries", async () => {
      const h = await buildHarness({
        paymentDoc: makePaymentDoc({
          webhookEvents: [
            {
              event: "transfer.success",
              reference,
              status: "succeeded",
              metadata: {},
            },
          ],
        }),
      });

      await h.processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          succeededData() as unknown as Record<string, unknown>,
        ),
      );

      expect(h.paymentModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(h.reservationService.commit).toHaveBeenCalledTimes(1);
    });
  });

  describe("fire-and-forget notification enqueue", () => {
    it("never fails the processor when the notifications queue rejects", async () => {
      const h = await buildHarness();
      h.notificationsQueue.add.mockRejectedValueOnce(new Error("Redis down"));

      await expect(
        h.processor.process(
          makeJob(
            PROCESS_WEBHOOK_JOB_NAME,
            succeededData() as unknown as Record<string, unknown>,
          ),
        ),
      ).resolves.toBeUndefined();

      expect(h.reservationService.commit).toHaveBeenCalledTimes(1);
      expect(h.paymentModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(h.auditService.enqueue).toHaveBeenCalledTimes(1);
    });
  });

  describe("custom-request payment confirmation (Phase 2 Tasks 6.1, 8.3)", () => {
    const customRequestId = new Types.ObjectId();

    it("locks the linked CustomRequest and enqueues create_production_job for custom_request orders", async () => {
      const h = await buildHarness({
        orderDoc: makeOrderDoc({
          status: "confirmed",
          channel: "custom_request",
          customRequestId,
          storeId,
          countryId,
        }),
      });

      await h.processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          succeededData() as unknown as Record<string, unknown>,
        ),
      );

      expect(h.customRequestsService.lock).toHaveBeenCalledTimes(1);
      expect(h.customRequestsService.lock).toHaveBeenCalledWith(
        String(customRequestId),
      );

      expect(h.productionQueue.add).toHaveBeenCalledTimes(1);
      const [jobName, payload, addOpts] = h.productionQueue.add.mock
        .calls[0] as unknown as [
        string,
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      expect(jobName).toBe("create_production_job");
      expect(payload["orderId"]).toBe(orderIdHex);
      expect(payload["customRequestId"]).toBe(String(customRequestId));
      expect(addOpts["jobId"]).toBe(`create_production_job:${orderIdHex}`);
    });

    it("does not enqueue a production job for online-channel orders", async () => {
      const h = await buildHarness({
        orderDoc: makeOrderDoc({
          status: "confirmed",
          channel: "online",
          customRequestId: null,
        }),
      });

      await h.processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          succeededData() as unknown as Record<string, unknown>,
        ),
      );

      expect(h.customRequestsService.lock).not.toHaveBeenCalled();
      expect(h.productionQueue.add).not.toHaveBeenCalled();
    });
  });
});
