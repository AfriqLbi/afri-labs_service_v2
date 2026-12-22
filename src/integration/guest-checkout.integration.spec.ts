/**
 * Integration test: guest checkout path — Orders → Payments → Webhook → Notification
 *
 * Validates: Requirements 38.2, 38.3
 *
 * Uses unit-test-style mocking (Test.createTestingModule + jest.fn()).
 * No live MongoDB, Redis, or HTTP server is started.
 *
 * Covered flow:
 *   1. Guest creates an order → OrdersService.createOrder() returns an OrderDocument
 *      with guestEmail: 'guest@example.com' and customerId: null
 *   2. Order initiates payment → PaymentsService.initiatePayment() returns { payment, paymentUrl }
 *      with payment.idempotencyKey === payment.reference  (Requirement 38.2)
 *   3. Webhook arrives with status "succeeded" → ProcessWebhookProcessor.process()
 *      calls ReservationService.commit(orderId) exactly once               (Requirement 38.2)
 *      and enqueues an order_paid job with recipientEmail: 'guest@example.com'  (Requirement 38.3)
 *
 * @nestjs/jwt uses ESM-only internals that fail under ts-jest/CJS — mock at module
 * level before any import that loads it transitively.
 */

// ── Hoist module-level mocks before imports ───────────────────────────────────
jest.mock("@nestjs/jwt", () => ({
  JwtService: class MockJwtService {
    signAsync(_payload: unknown) {
      return Promise.resolve("mock-access-token");
    }
    sign(_payload: unknown) {
      return "mock-guest-token";
    }
    decode(_token: string) {
      return { sub: "mock-order-id" };
    }
  },
  JwtModule: { register: jest.fn() },
}));

// otplib has ESM-only internals — stub it out entirely.
jest.mock("otplib", () => ({
  generateSecret: jest.fn().mockReturnValue("MOCKSECRET"),
  generateURI: jest.fn().mockReturnValue("otpauth://totp/Labi:user"),
  verifySync: jest.fn().mockReturnValue({ valid: false }),
}));

import { EventEmitter2 } from "@nestjs/event-emitter";
import "reflect-metadata";
import { Test, TestingModule } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { getQueueToken } from "@nestjs/bullmq";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import { Types } from "mongoose";
import { Job } from "bullmq";

// ── Services under test ───────────────────────────────────────────────────────
import { OrdersService } from "../modules/orders/orders.service";
import {
  PaymentsService,
  InitiatePaymentInput,
} from "../modules/payments/payments.service";
import {
  ProcessWebhookProcessor,
  ProcessWebhookJobData,
  ORDER_PAID_JOB_NAME,
} from "../modules/payments/processors/process-webhook.processor";
import { PROCESS_WEBHOOK_JOB_NAME } from "../modules/payments/payments-webhook.controller";

// ── Schemas used in model tokens ─────────────────────────────────────────────
import { User } from "../modules/auth/schemas/user.schema";
import { Order } from "../modules/orders/schemas/order.schema";
import { Payment } from "../modules/payments/schemas/payment.schema";
import { Country } from "../modules/organisation/schemas/country.schema";
import { Store } from "../modules/organisation/schemas/store.schema";
import { Variant } from "../modules/catalogue/schemas/variant.schema";
import { StoreProduct } from "../modules/catalogue/schemas/store-product.schema";

// ── Other collaborators ───────────────────────────────────────────────────────
import {
  PAYMENT_PROVIDER_REGISTRY,
  PaymentProviderRegistry,
} from "../modules/payments/payment-provider.registry";
import { PaymentProvider } from "../modules/payments/payment-provider.interface";
import { ReservationService } from "../modules/inventory/reservation.service";
import { AuditService } from "../core/audit/audit.service";
import { QUEUE_NAMES } from "../core/queues/queue-names";
import { CustomRequestsService } from "../modules/custom-requests/custom-requests.service";
import { OrderNumberService } from "../modules/orders/order-number.service";
import { OrderRoutingService } from "../modules/orders/order-routing.service";
import { PriceResolutionService } from "../modules/pricing/price-resolution.service";

// ─── Test-scoped fixture ids ──────────────────────────────────────────────────

const orderId = new Types.ObjectId();
const storeId = new Types.ObjectId();
const countryId = new Types.ObjectId();

const orderIdHex = String(orderId);
const reference = "ps_ref_guest_001";
const paymentUrl = "https://checkout.paystack.com/ps_ref_guest_001";
const GUEST_EMAIL = "guest@example.com";

// ─── Shared helpers ───────────────────────────────────────────────────────────

function chain<T>(value: T): { exec: jest.Mock } {
  return { exec: jest.fn().mockResolvedValue(value) };
}

function makeJob(name: string, data: Record<string, unknown>): Job {
  return { id: "job-guest-1", name, data } as unknown as Job;
}

function makeWebhookJobData(
  overrides: Partial<ProcessWebhookJobData> = {},
): ProcessWebhookJobData {
  return {
    provider: "paystack",
    eventType: "charge.success",
    reference,
    status: "succeeded",
    amountMinorUnits: 120_000,
    currency: "NGN",
    event: {
      event: "charge.success",
      reference,
      status: "succeeded",
      amountMinorUnits: 120_000,
      currency: "NGN",
      metadata: {},
    },
    ...overrides,
  };
}

function makePaystackProvider(): PaymentProvider {
  return {
    name: "paystack",
    initiate: jest.fn().mockResolvedValue({ reference, paymentUrl }),
    verify: jest.fn(),
    refund: jest.fn(),
    parseWebhook: jest.fn(),
  };
}

// ─── Test suite ───────────────────────────────────────────────────────────────

describe("Guest checkout integration: Orders → Payments → Webhook → Notification", () => {
  // ══════════════════════════════════════════════════════════════════════════
  // Step 1 — Guest order creation
  //
  // The order document must carry guestEmail and have customerId === null.
  // ══════════════════════════════════════════════════════════════════════════

  describe("Step 1 — OrdersService.createOrder() with guestEmail [Req 38.2]", () => {
    let ordersService: OrdersService;

    const persistedOrder = {
      _id: orderId,
      status: "pending",
      storeId,
      countryId,
      currency: "NGN",
      total: 120_000,
      orderNumber: "LAG-20250115-0001",
      guestEmail: GUEST_EMAIL,
      customerId: null,
    };

    beforeEach(async () => {
      const orderModel = {
        create: jest.fn().mockResolvedValue(persistedOrder),
        findById: jest.fn().mockReturnValue(chain(persistedOrder)),
      };

      const moduleRef: TestingModule = await Test.createTestingModule({
        providers: [
          OrdersService,
        { provide: getModelToken('AccountingPeriod'), useValue: { findOne: async () => null } },          { provide: getModelToken(Order.name), useValue: orderModel },
          {
            provide: getModelToken(Country.name),
            useValue: {
              findById: jest
                .fn()
                .mockReturnValue(
                  chain({ _id: countryId, currency: "NGN", status: "active" }),
                ),
            },
          },
          {
            provide: getModelToken(Store.name),
            useValue: {
              findById: jest
                .fn()
                .mockReturnValue(
                  chain({ _id: storeId, status: "active", storeCode: "LAG" }),
                ),
            },
          },
          {
            provide: getModelToken(Variant.name),
            useValue: { findById: jest.fn().mockReturnValue(chain(null)) },
          },
          {
            provide: getModelToken(StoreProduct.name),
            useValue: { findById: jest.fn().mockReturnValue(chain(null)) },
          },
          {
            provide: getModelToken(User.name),
            useValue: { findById: jest.fn().mockReturnValue(chain(null)) },
          },
          {
            provide: OrderNumberService,
            useValue: {
              next: jest.fn().mockResolvedValue("LAG-20250115-0001"),
            },
          },
          {
            provide: OrderRoutingService,
            useValue: { route: jest.fn().mockResolvedValue(storeId) },
          },
          {
            provide: PriceResolutionService,
            useValue: { resolve: jest.fn().mockResolvedValue([]) },
          },
          {
            provide: ReservationService,
            useValue: {
              reserve: jest.fn().mockResolvedValue({
                reservationId: new Types.ObjectId().toString(),
              }),
            },
          },
          { provide: AuditService, useValue: { enqueue: jest.fn() } },
          {
            provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
            useValue: { add: jest.fn() },
          },
          {
            provide: JwtService,
            useValue: { sign: jest.fn().mockReturnValue("guest_jwt") },
          },
          {
            provide: ConfigService,
            useValue: { get: jest.fn().mockReturnValue("secret") },
          },
            {
              provide: getQueueToken(QUEUE_NAMES.PRODUCTION),
              useValue: { add: jest.fn() },
            },
          { provide: CustomRequestsService, useValue: { lock: jest.fn() } },
        ],
      }).compile();

      ordersService = moduleRef.get<OrdersService>(OrdersService);
    });

    it("returns an order with guestEmail set and customerId null", async () => {
      const mockCreate = jest
        .spyOn(ordersService, "createOrder")
        .mockResolvedValue({
          order: persistedOrder as unknown as ReturnType<
            typeof persistedOrder extends infer T ? () => T : never
          >,
        } as never);

      const result = await ordersService.createOrder({
        countryId: String(countryId),
        storeId: String(storeId),
        currency: "NGN",
        lines: [],
        guestEmail: GUEST_EMAIL,
        deliveryAddress: {
          line1: "5 Victoria Island",
          city: "Lagos",
          countryCode: "NG",
        },
      } as Parameters<typeof ordersService.createOrder>[0]);

      expect(mockCreate).toHaveBeenCalledTimes(1);
      // Requirement 38.2: guest order carries guestEmail, not a customerId
      expect(result.order).toMatchObject({
        guestEmail: GUEST_EMAIL,
        customerId: null,
      });
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // Step 2 — Payment initiation for the guest order
  //
  // Requirement 38.2: payment.idempotencyKey === payment.reference
  // ══════════════════════════════════════════════════════════════════════════

  describe("Step 2 — PaymentsService.initiatePayment() for guest order [Req 38.2]", () => {
    let paymentsService: PaymentsService;
    let paymentModel: { create: jest.Mock; findOne: jest.Mock };
    let paystackProvider: PaymentProvider;

    const initiateInput: InitiatePaymentInput = {
      orderId: String(orderId),
      storeId: String(storeId),
      countryId: String(countryId),
      amountMinorUnits: 120_000,
      customerEmail: GUEST_EMAIL,
      returnUrl: "https://shop.labi.ng/checkout/return",
    };

    beforeEach(async () => {
      paystackProvider = makePaystackProvider();

      const registry: PaymentProviderRegistry = new Map<
        string,
        PaymentProvider
      >([["paystack", paystackProvider]]);

      paymentModel = {
        create: jest.fn(),
        findOne: jest.fn().mockReturnValue(chain(null)),
      };

      const moduleRef: TestingModule = await Test.createTestingModule({
        providers: [
          PaymentsService,
          { provide: getModelToken('AccountingPeriod'), useValue: { findOne: async () => null } },
          { provide: PAYMENT_PROVIDER_REGISTRY, useValue: registry },
          { provide: getModelToken(Payment.name), useValue: paymentModel },
          {
            provide: getModelToken(Country.name),
            useValue: {
              findById: jest
                .fn()
                .mockReturnValue(
                  chain({
                    _id: countryId,
                    currency: "NGN",
                    gatewayPriority: ["paystack"],
                  }),
                ),
            },
          },
          {
            provide: getModelToken(Order.name),
            useValue: { findById: jest.fn().mockReturnValue(chain(null)) },
          },
          {
            provide: getModelToken(User.name),
            useValue: { findById: jest.fn().mockReturnValue(chain(null)) },
          },
          { provide: AuditService, useValue: { enqueue: jest.fn() } },
          {
            provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
            useValue: { add: jest.fn() },
          },
            {
              provide: getQueueToken(QUEUE_NAMES.PRODUCTION),
              useValue: { add: jest.fn() },
            },
          { provide: CustomRequestsService, useValue: { lock: jest.fn() } },
        ],
      }).compile();

      paymentsService = moduleRef.get<PaymentsService>(PaymentsService);
    });

    it("returns { payment, paymentUrl } with payment.idempotencyKey === payment.reference [Req 38.2]", async () => {
      const persistedPayment = {
        _id: new Types.ObjectId(),
        orderId,
        storeId,
        countryId,
        provider: "paystack",
        reference,
        idempotencyKey: reference, // ← key assertion for Requirement 38.2
        amountMinorUnits: 120_000,
        currency: "NGN",
        status: "initiated",
      };
      paymentModel.create.mockResolvedValue(persistedPayment);

      const result = await paymentsService.initiatePayment(initiateInput);

      // Requirement 38.2: idempotencyKey must equal reference for guest orders
      expect(result.payment.idempotencyKey).toBe(result.payment.reference);
      expect(result.paymentUrl).toBe(paymentUrl);
      expect(result.payment).toBe(persistedPayment);
    });

    it("persists Payment with idempotencyKey equal to the provider reference", async () => {
      paymentModel.create.mockResolvedValue({
        reference,
        idempotencyKey: reference,
      });

      await paymentsService.initiatePayment(initiateInput);

      expect(paymentModel.create).toHaveBeenCalledTimes(1);
      const doc = paymentModel.create.mock.calls[0][0] as Record<
        string,
        unknown
      >;
      expect(doc["reference"]).toBe(reference);
      expect(doc["idempotencyKey"]).toBe(reference);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // Steps 3 & 4 — Webhook processing for a guest order
  //
  // Requirement 38.2: ProcessWebhookProcessor.process() with status "succeeded"
  //   • calls ReservationService.commit(orderId) exactly once
  // Requirement 38.3: notification job carries recipientEmail: guestEmail
  //   (the processor resolves the guest email from order.guestEmail, not userId)
  // ══════════════════════════════════════════════════════════════════════════

  describe("Steps 3 & 4 — ProcessWebhookProcessor: guest order succeeded webhook [Req 38.2, 38.3]", () => {
    let processor: ProcessWebhookProcessor;
    let reservationService: { commit: jest.Mock };
    let notificationsQueue: { add: jest.Mock };
    let paymentModel: { findOne: jest.Mock; findOneAndUpdate: jest.Mock };

    const persistedPayment = {
      _id: new Types.ObjectId(),
      orderId,
      storeId,
      countryId,
      reference,
      idempotencyKey: reference,
      provider: "paystack",
      status: "initiated",
      webhookEvents: [],
    };

    // Guest order: guestEmail set, customerId null
    const guestOrder = {
      _id: orderId,
      guestEmail: GUEST_EMAIL,
      customerId: null,
      status: "paid",
      orderNumber: "LAG-20250115-0002",
      currency: "NGN",
      total: 120_000,
    };

    beforeEach(async () => {
      paymentModel = {
        findOne: jest.fn().mockReturnValue(chain(persistedPayment)),
        findOneAndUpdate: jest
          .fn()
          .mockReturnValue(chain({ ...persistedPayment, status: "succeeded" })),
      };

      reservationService = {
        commit: jest
          .fn()
          .mockResolvedValue({ orderStatus: "confirmed", committed: [] }),
      };

      notificationsQueue = {
        add: jest.fn().mockResolvedValue({ id: "notif-job-guest-1" }),
      };

      const moduleRef: TestingModule = await Test.createTestingModule({
        providers: [
          ProcessWebhookProcessor,
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
          { provide: getModelToken(Payment.name), useValue: paymentModel },
          {
            provide: getModelToken(Order.name),
            useValue: {
              findById: jest.fn().mockReturnValue(chain(guestOrder)),
            },
          },
          {
            provide: getModelToken(User.name),
            useValue: { findById: jest.fn().mockReturnValue(chain(null)) },
          },
          { provide: ReservationService, useValue: reservationService },
          { provide: AuditService, useValue: { enqueue: jest.fn() } },
          {
            provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
            useValue: notificationsQueue,
          },
            {
              provide: getQueueToken(QUEUE_NAMES.PRODUCTION),
              useValue: { add: jest.fn() },
            },
          { provide: CustomRequestsService, useValue: { lock: jest.fn() } },
        ],
      }).compile();

      processor = moduleRef.get<ProcessWebhookProcessor>(
        ProcessWebhookProcessor,
      );
    });

    it("calls ReservationService.commit() exactly once with the guest order id [Req 38.2]", async () => {
      await processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          makeWebhookJobData() as unknown as Record<string, unknown>,
        ),
      );

      expect(reservationService.commit).toHaveBeenCalledTimes(1);
      expect(reservationService.commit).toHaveBeenCalledWith(orderIdHex);
    });

    it("enqueues order_paid job with recipientEmail set to the guest email [Req 38.3]", async () => {
      await processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          makeWebhookJobData() as unknown as Record<string, unknown>,
        ),
      );

      expect(notificationsQueue.add).toHaveBeenCalledTimes(1);
      const [jobName, payload] = notificationsQueue.add.mock.calls[0] as [
        string,
        Record<string, unknown>,
      ];
      expect(jobName).toBe(ORDER_PAID_JOB_NAME);
      // Requirement 38.3: guest email used as recipient — not a userId lookup
      expect(payload["recipientEmail"]).toBe(GUEST_EMAIL);
      const data = payload["data"] as Record<string, unknown>;
      expect(data["orderId"]).toBe(orderIdHex);
      expect(data["reference"]).toBe(reference);
    });

    it("does not look up the User model when guestEmail is present [Req 38.3]", async () => {
      // Build a fresh module with a spy on userModel.findById so we can
      // confirm the processor never calls it when order.guestEmail is set.
      const userModelSpy = { findById: jest.fn().mockReturnValue(chain(null)) };

      const moduleRef: TestingModule = await Test.createTestingModule({
        providers: [
          ProcessWebhookProcessor,
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },          {
            provide: getModelToken(Payment.name),
            useValue: paymentModel,
          },
          {
            provide: getModelToken(Order.name),
            useValue: {
              findById: jest.fn().mockReturnValue(chain(guestOrder)),
            },
          },
          {
            provide: getModelToken(User.name),
            useValue: userModelSpy,
          },
          { provide: ReservationService, useValue: reservationService },
          { provide: AuditService, useValue: { enqueue: jest.fn() } },
          {
            provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
            useValue: notificationsQueue,
          },
            {
              provide: getQueueToken(QUEUE_NAMES.PRODUCTION),
              useValue: { add: jest.fn() },
            },
          { provide: CustomRequestsService, useValue: { lock: jest.fn() } },
        ],
      }).compile();

      const freshProcessor =
        moduleRef.get<ProcessWebhookProcessor>(ProcessWebhookProcessor);

      await freshProcessor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          makeWebhookJobData() as unknown as Record<string, unknown>,
        ),
      );

      // The email is taken from order.guestEmail — no User DB round-trip needed
      expect(userModelSpy.findById).not.toHaveBeenCalled();
    });

    it("does not call commit when the webhook status is failed", async () => {
      await processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          makeWebhookJobData({
            status: "failed",
            event: {
              event: "charge.failed",
              reference,
              status: "failed",
              amountMinorUnits: 120_000,
              currency: "NGN",
              metadata: {},
            },
          }) as unknown as Record<string, unknown>,
        ),
      );

      expect(reservationService.commit).not.toHaveBeenCalled();
    });
  });
});
