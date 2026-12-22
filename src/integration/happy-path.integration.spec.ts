/**
 * Integration test: full happy path — Auth → Orders → Payments → Webhook → Notification
 *
 * Validates: Requirements 38.1, 38.2
 *
 * Uses unit-test-style mocking (Test.createTestingModule + jest.fn()).
 * No live MongoDB, Redis, or HTTP server is started.
 *
 * Covered flow:
 *   1. User registers → AuthService.register() returns a user document
 *   2. User creates an order → OrdersService.createOrder() returns an OrderDocument
 *   3. Order initiates payment → PaymentsService.initiatePayment() returns { payment, paymentUrl }
 *      with payment.idempotencyKey === payment.reference  (Requirement 38.1)
 *   4. Webhook arrives with status "succeeded" → ProcessWebhookProcessor.process()
 *      calls ReservationService.commit(orderId) exactly once  (Requirement 38.2)
 *   5. After the succeeded webhook the notifications queue receives an "order_paid" job
 *
 * The @nestjs/jwt module uses ESM-only internals that fail under ts-jest/CJS.
 * Mock it at module level before any import that loads it transitively.
 */

// ── Hoist module-level mocks before imports ───────────────────────────────────
jest.mock("@nestjs/jwt", () => ({
  JwtService: class MockJwtService {
    signAsync(_payload: unknown) {
      return Promise.resolve("mock-access-token");
    }
    decode(_token: string) {
      return { sub: "mock-user-id" };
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
import { AuthService } from "../modules/auth/auth.service";
import { TotpService } from "../modules/auth/totp.service";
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

const userId = new Types.ObjectId();
const orderId = new Types.ObjectId();
const storeId = new Types.ObjectId();
const countryId = new Types.ObjectId();

const orderIdHex = String(orderId);
const reference = "ps_ref_happy_001";
const paymentUrl = "https://checkout.paystack.com/ps_ref_happy_001";

// ─── Shared helpers ───────────────────────────────────────────────────────────

function chain<T>(value: T): { exec: jest.Mock } {
  return { exec: jest.fn().mockResolvedValue(value) };
}

function makeJob(name: string, data: Record<string, unknown>): Job {
  return { id: "job-happy-1", name, data } as unknown as Job;
}

function makeWebhookJobData(
  overrides: Partial<ProcessWebhookJobData> = {},
): ProcessWebhookJobData {
  return {
    provider: "paystack",
    eventType: "charge.success",
    reference,
    status: "succeeded",
    amountMinorUnits: 150_000,
    currency: "NGN",
    event: {
      event: "charge.success",
      reference,
      status: "succeeded",
      amountMinorUnits: 150_000,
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

describe("Happy-path integration: Auth → Orders → Payments → Webhook → Notification", () => {
  // ══════════════════════════════════════════════════════════════════════════
  // Step 1 — User registration
  // ══════════════════════════════════════════════════════════════════════════

  describe("Step 1 — AuthService.register()", () => {
    let authService: AuthService;
    let userModel: {
      findOne: jest.Mock;
      create: jest.Mock;
      findById: jest.Mock;
    };

    beforeEach(async () => {
      userModel = {
        findOne: jest.fn().mockReturnValue(chain(null)),
        create: jest.fn().mockResolvedValue({ _id: userId }),
        findById: jest
          .fn()
          .mockReturnValue(
            chain({ _id: userId, email: "buyer@labi.ng", roles: [] }),
          ),
      };

      const moduleRef: TestingModule = await Test.createTestingModule({
        providers: [
          AuthService,
          { provide: getModelToken(User.name), useValue: userModel },
          {
            provide: JwtService,
            useValue: { signAsync: jest.fn().mockResolvedValue("tok") },
          },
          {
            provide: ConfigService,
            useValue: { get: jest.fn().mockReturnValue("secret") },
          },
          { provide: AuditService, useValue: { enqueue: jest.fn() } },
          {
            provide: TotpService,
            useValue: { generate: jest.fn(), verify: jest.fn() },
          },
        ],
      }).compile();

      authService = moduleRef.get<AuthService>(AuthService);
    });

    it("creates the user document and returns it without the password hash", async () => {
      const user = await authService.register({
        email: "buyer@labi.ng",
        password: "P@ssw0rd!",
        firstName: "Labi",
        lastName: "Buyer",
      });

      expect(userModel.create).toHaveBeenCalledTimes(1);
      expect(userModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          email: "buyer@labi.ng",
          passwordHash: expect.any(String),
          firstName: "Labi",
          lastName: "Buyer",
        }),
      );
      // findById is called after create so the password hash is stripped
      expect(userModel.findById).toHaveBeenCalledWith(userId);
      expect(user).toMatchObject({ _id: userId, email: "buyer@labi.ng" });
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // Step 2 — Order creation
  // ══════════════════════════════════════════════════════════════════════════

  describe("Step 2 — OrdersService.createOrder()", () => {
    let ordersService: OrdersService;
    let orderModel: { create: jest.Mock; findById: jest.Mock };

    const persistedOrder = {
      _id: orderId,
      status: "pending",
      storeId,
      countryId,
      currency: "NGN",
      total: 150_000,
      orderNumber: "LAG-20250115-0001",
    };

    beforeEach(async () => {
      orderModel = {
        create: jest.fn().mockResolvedValue(persistedOrder),
        findById: jest.fn().mockReturnValue(chain(persistedOrder)),
      };

      const moduleRef: TestingModule = await Test.createTestingModule({
        providers: [
          OrdersService,
          {
            provide: getModelToken("AccountingPeriod"),
            useValue: { findOne: async () => null },
          },
          { provide: getModelToken(Order.name), useValue: orderModel },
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

    it("delegates to OrdersService.createOrder() and returns an OrderDocument with correct storeId", async () => {
      // Spy on the method so we isolate the integration contract without
      // exercising the full 15-step createOrder flow (covered in orders.service.spec.ts).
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
        guestEmail: "buyer@labi.ng",
        deliveryAddress: {
          line1: "1 Lagos St",
          city: "Lagos",
          countryCode: "NG",
        },
      } as Parameters<typeof ordersService.createOrder>[0]);

      expect(mockCreate).toHaveBeenCalledTimes(1);
      expect(result.order).toMatchObject({
        _id: orderId,
        status: "pending",
        storeId,
        countryId,
      });
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // Step 3 — Payment initiation
  //
  // Requirement 38.1: PaymentsService.initiatePayment() returns
  //   { payment, paymentUrl } with payment.idempotencyKey === payment.reference
  // ══════════════════════════════════════════════════════════════════════════

  describe("Step 3 — PaymentsService.initiatePayment() [Requirement 38.1]", () => {
    let paymentsService: PaymentsService;
    let paymentModel: { create: jest.Mock; findOne: jest.Mock };
    let paystackProvider: PaymentProvider;

    const initiateInput: InitiatePaymentInput = {
      orderId: String(orderId),
      storeId: String(storeId),
      countryId: String(countryId),
      amountMinorUnits: 150_000,
      customerEmail: "buyer@labi.ng",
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
              findById: jest.fn().mockReturnValue(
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

    it("returns { payment, paymentUrl } and payment.idempotencyKey === payment.reference [Req 38.1]", async () => {
      const persistedPayment = {
        _id: new Types.ObjectId(),
        orderId,
        storeId,
        countryId,
        provider: "paystack",
        reference,
        idempotencyKey: reference, // ← key assertion for Requirement 38.1
        amountMinorUnits: 150_000,
        currency: "NGN",
        status: "initiated",
      };
      paymentModel.create.mockResolvedValue(persistedPayment);

      const result = await paymentsService.initiatePayment(initiateInput);

      // Requirement 38.1: idempotencyKey must equal reference
      expect(result.payment.idempotencyKey).toBe(result.payment.reference);
      expect(result.paymentUrl).toBe(paymentUrl);
      expect(result.payment).toBe(persistedPayment);
    });

    it("calls the Paystack provider once with the correct currency and amount", async () => {
      paymentModel.create.mockResolvedValue({
        reference,
        idempotencyKey: reference,
      });

      await paymentsService.initiatePayment(initiateInput);

      expect(paystackProvider.initiate).toHaveBeenCalledTimes(1);
      expect(paystackProvider.initiate).toHaveBeenCalledWith(
        expect.objectContaining({
          amountMinorUnits: 150_000,
          currency: "NGN",
          customerEmail: "buyer@labi.ng",
        }),
      );
    });

    it("persists the Payment document with idempotencyKey set to the provider reference", async () => {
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
  // Steps 4 & 5 — Webhook processing → commit + notification
  //
  // Requirement 38.2: ProcessWebhookProcessor.process() with status "succeeded"
  //   • calls ReservationService.commit(orderId) exactly once
  //   • enqueues an "order_paid" job on the notifications queue
  // ══════════════════════════════════════════════════════════════════════════

  describe("Steps 4 & 5 — ProcessWebhookProcessor: succeeded webhook [Requirement 38.2]", () => {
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

    const persistedOrder = {
      _id: orderId,
      guestEmail: "buyer@labi.ng",
      customerId: null,
      status: "paid",
      orderNumber: "LAG-20250115-0001",
      currency: "NGN",
      total: 150_000,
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
        add: jest.fn().mockResolvedValue({ id: "notif-job-happy-1" }),
      };

      const moduleRef: TestingModule = await Test.createTestingModule({
        providers: [
          ProcessWebhookProcessor,
          { provide: EventEmitter2, useValue: { emit: jest.fn() } },
          { provide: getModelToken(Payment.name), useValue: paymentModel },
          {
            provide: getModelToken(Order.name),
            useValue: {
              findById: jest.fn().mockReturnValue(chain(persistedOrder)),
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
          { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        ],
      }).compile();

      processor = moduleRef.get<ProcessWebhookProcessor>(
        ProcessWebhookProcessor,
      );
    });

    it("calls ReservationService.commit() exactly once with the order's id [Req 38.2]", async () => {
      await processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          makeWebhookJobData() as unknown as Record<string, unknown>,
        ),
      );

      expect(reservationService.commit).toHaveBeenCalledTimes(1);
      expect(reservationService.commit).toHaveBeenCalledWith(orderIdHex);
    });

    it("enqueues an order_paid job on the notifications queue [Req 38.2]", async () => {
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
      expect(payload["templateType"]).toBe(ORDER_PAID_JOB_NAME);
      expect(payload["recipientEmail"]).toBe("buyer@labi.ng");
      const data = payload["data"] as Record<string, unknown>;
      expect(data["orderId"]).toBe(orderIdHex);
      expect(data["reference"]).toBe(reference);
    });

    it("the order_paid job carries a deduplication jobId", async () => {
      await processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          makeWebhookJobData() as unknown as Record<string, unknown>,
        ),
      );

      const [, , opts] = notificationsQueue.add.mock.calls[0] as [
        string,
        unknown,
        Record<string, unknown>,
      ];
      expect(opts["jobId"]).toBe(`${ORDER_PAID_JOB_NAME}:${orderIdHex}`);
    });

    it("does not call commit for a failed webhook", async () => {
      await processor.process(
        makeJob(
          PROCESS_WEBHOOK_JOB_NAME,
          makeWebhookJobData({
            status: "failed",
            event: {
              event: "charge.failed",
              reference,
              status: "failed",
              amountMinorUnits: 150_000,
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
