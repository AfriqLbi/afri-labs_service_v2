/**
 * Property-based tests for the payments module (Task 23.7).
 *
 * Uses Jest mocks only — no fast-check or live MongoDB/Redis required.
 *
 * Property 31 — Payment status is read-only outside the webhook processor
 *   Validates: Requirement 31.1
 *
 * Property 32 — Webhook idempotency prevents duplicate stock commits
 *   Validates: Requirement 30.4
 *
 * Property 33 — Gateway reference is the idempotency key
 *   Validates: Requirement 29.3
 */

import { EventEmitter2 } from "@nestjs/event-emitter";
import "reflect-metadata";

import { getModelToken } from "@nestjs/mongoose";
import { getQueueToken } from "@nestjs/bullmq";
import { Test, TestingModule } from "@nestjs/testing";
import { Types, Model } from "mongoose";
import { Job } from "bullmq";

import { PaymentsService } from "./payments.service";
import {
  PAYMENT_PROVIDER_REGISTRY,
  PaymentProviderRegistry,
} from "./payment-provider.registry";
import { PaymentProvider } from "./payment-provider.interface";
import { Payment, PaymentDocument } from "./schemas/payment.schema";
import {
  Country,
  CountryDocument,
} from "../organisation/schemas/country.schema";
import { Order, OrderDocument } from "../orders/schemas/order.schema";
import { User, UserDocument } from "../auth/schemas/user.schema";
import { AuditService } from "../../core/audit/audit.service";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { CustomRequestsService } from "../custom-requests/custom-requests.service";
import { ScopeContext } from "../../shared/types/scope-context.types";

import {
  ProcessWebhookProcessor,
  ProcessWebhookJobData,
} from "./processors/process-webhook.processor";
import { PROCESS_WEBHOOK_JOB_NAME } from "./payments-webhook.controller";
import { ReservationService } from "../inventory/reservation.service";

// ─── Shared fixture helpers ───────────────────────────────────────────────────

function makeProviderStub(name: string): PaymentProvider {
  return {
    name: name as PaymentProvider["name"],
    initiate: jest.fn(),
    verify: jest.fn(),
    refund: jest.fn(),
    parseWebhook: jest.fn(),
  };
}

function makeJob(name: string, data: Record<string, unknown>): Job {
  return { id: "job-prop-test", name, data } as unknown as Job;
}

function chain<T>(value: T): { exec: jest.Mock } {
  return { exec: jest.fn().mockResolvedValue(value) };
}

const orderId = new Types.ObjectId();
const storeId = new Types.ObjectId();
const countryId = new Types.ObjectId();
const customerId = new Types.ObjectId();

const reference = "prop_ref_001";
const eventType = "charge.success";

const superAdminCtx: ScopeContext = {
  userId: "root-user",
  companyId: "company-1",
  countryIds: [],
  storeIds: [],
  roles: ["super_admin"],
};

// ─────────────────────────────────────────────────────────────────────────────
// Property 31 — Payment status is read-only outside the webhook processor
// Validates: Requirement 31.1
// ─────────────────────────────────────────────────────────────────────────────

describe("Property 31 — getPaymentStatus never mutates the Payment document (Requirement 31.1)", () => {
  let service: PaymentsService;
  let paymentModel: {
    findOne: jest.Mock;
    findOneAndUpdate: jest.Mock;
    updateOne: jest.Mock;
    save: jest.Mock;
  };
  let orderModel: { findById: jest.Mock };

  const paystackStub = makeProviderStub("paystack");

  const paymentDoc = {
    orderId,
    storeId,
    countryId,
    provider: "paystack",
    reference,
    status: "pending",
    webhookEvents: [],
  };

  const orderDoc = {
    _id: orderId,
    storeId,
    customerId,
    guestEmail: null,
    status: "confirmed",
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    (paystackStub.verify as jest.Mock).mockResolvedValue({
      reference,
      status: "pending",
      amountMinorUnits: 150000,
      currency: "NGN",
    });

    paymentModel = {
      findOne: jest.fn().mockReturnValue(chain(paymentDoc)),
      findOneAndUpdate: jest.fn(),
      updateOne: jest.fn(),
      save: jest.fn(),
    };

    orderModel = {
      findById: jest.fn().mockReturnValue(chain(orderDoc)),
    };

    const registry: PaymentProviderRegistry = new Map([
      ["paystack", paystackStub],
    ]);

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentsService,
        {
          provide: getModelToken("AccountingPeriod"),
          useValue: { findOne: async () => null },
        },
        { provide: PAYMENT_PROVIDER_REGISTRY, useValue: registry },
        { provide: getModelToken(Payment.name), useValue: paymentModel },
        {
          provide: getModelToken(Country.name),
          useValue: { findById: jest.fn() },
        },
        { provide: getModelToken(Order.name), useValue: orderModel },
        {
          provide: getModelToken(User.name),
          useValue: { findById: jest.fn() },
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

    service = moduleRef.get(PaymentsService);
  });

  it("resolves the provider verify result without calling any write operation on paymentModel", async () => {
    await service.getPaymentStatus(reference, superAdminCtx);

    expect(paymentModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(paymentModel.updateOne).not.toHaveBeenCalled();
    expect(paymentModel.save).not.toHaveBeenCalled();
  });

  it("never calls findOneAndUpdate even when the provider returns a different status than the stored one", async () => {
    (paystackStub.verify as jest.Mock).mockResolvedValue({
      reference,
      status: "succeeded",
      amountMinorUnits: 150000,
      currency: "NGN",
    });

    await service.getPaymentStatus(reference, superAdminCtx);

    expect(paymentModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(paymentModel.updateOne).not.toHaveBeenCalled();
    expect(paymentModel.save).not.toHaveBeenCalled();
  });

  it("includes the locally persisted paymentStatus in the returned result without writing", async () => {
    const result = await service.getPaymentStatus(reference, superAdminCtx);

    expect(result.paymentStatus).toBe("pending");
    expect(paymentModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(paymentModel.updateOne).not.toHaveBeenCalled();
    expect(paymentModel.save).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Property 32 — Webhook idempotency prevents duplicate stock commits
// Validates: Requirement 30.4
// ─────────────────────────────────────────────────────────────────────────────

describe("Property 32 — Webhook idempotency prevents duplicate stock commits (Requirement 30.4)", () => {
  interface ProcessorHarness {
    processor: ProcessWebhookProcessor;
    paymentModel: { findOne: jest.Mock; findOneAndUpdate: jest.Mock };
    reservationService: { commit: jest.Mock };
  }

  const rawEvent = {
    event: eventType,
    reference,
    status: "succeeded",
    amountMinorUnits: 150000,
    currency: "NGN",
    metadata: {},
  };

  const succeededData: ProcessWebhookJobData = {
    provider: "paystack",
    eventType,
    reference,
    status: "succeeded",
    amountMinorUnits: 150000,
    currency: "NGN",
    event: rawEvent,
  };

  async function buildProcessorHarness(
    initialWebhookEvents: unknown[] = [],
  ): Promise<ProcessorHarness> {
    // On first call findOneAndUpdate returns the payment with the event appended.
    // On subsequent calls the payment already carries the event (idempotent).
    const paymentWithEvent = {
      _id: new Types.ObjectId(),
      orderId,
      storeId,
      countryId,
      reference,
      idempotencyKey: reference,
      provider: "paystack",
      status: "succeeded",
      webhookEvents: [rawEvent],
    };

    const basePayment = {
      _id: paymentWithEvent._id,
      orderId,
      storeId,
      countryId,
      reference,
      idempotencyKey: reference,
      provider: "paystack",
      status: "initiated",
      webhookEvents: initialWebhookEvents,
    };

    // findOne returns the base document on first call, then the updated one
    // (simulating the state after the first successful process call).
    const paymentModel = {
      findOne: jest
        .fn()
        .mockReturnValueOnce(chain(basePayment)) // first call: fresh payment
        .mockReturnValue(chain(paymentWithEvent)), // subsequent calls: event already recorded
      findOneAndUpdate: jest.fn().mockReturnValue(chain(paymentWithEvent)),
    };

    const orderModel = {
      findById: jest.fn().mockReturnValue(
        chain({
          _id: orderId,
          guestEmail: "buyer@example.com",
          customerId,
          status: "confirmed",
          orderNumber: "LAG-20250115-0001",
          currency: "NGN",
          total: 150000,
        }),
      ),
    };

    const reservationService = {
      commit: jest
        .fn()
        .mockResolvedValue({ orderStatus: "confirmed", committed: [] }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        ProcessWebhookProcessor,
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        { provide: getModelToken(Payment.name), useValue: paymentModel },
        { provide: getModelToken(Order.name), useValue: orderModel },
        {
          provide: getModelToken(User.name),
          useValue: { findById: jest.fn() },
        },
        { provide: ReservationService, useValue: reservationService },
        { provide: AuditService, useValue: { enqueue: jest.fn() } },
        {
          provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
          useValue: { add: jest.fn().mockResolvedValue({ id: "notif-job" }) },
        },
        {
          provide: getQueueToken(QUEUE_NAMES.PRODUCTION),
          useValue: { add: jest.fn() },
        },
        { provide: CustomRequestsService, useValue: { lock: jest.fn() } },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
      ],
    }).compile();

    return {
      processor: moduleRef.get<ProcessWebhookProcessor>(
        ProcessWebhookProcessor,
      ),
      paymentModel,
      reservationService,
    };
  }

  it("calls reservationService.commit exactly once when the same job is delivered twice", async () => {
    const h = await buildProcessorHarness();

    const job = makeJob(
      PROCESS_WEBHOOK_JOB_NAME,
      succeededData as unknown as Record<string, unknown>,
    );

    // First delivery — payment has no recorded events yet.
    await h.processor.process(job);

    // Second delivery — the payment now carries the event in webhookEvents,
    // so the processor treats it as a no-op.
    await h.processor.process(job);

    // commit must have been called exactly once despite two deliveries.
    expect(h.reservationService.commit).toHaveBeenCalledTimes(1);
    expect(h.reservationService.commit).toHaveBeenCalledWith(String(orderId));
  });

  it("does not call findOneAndUpdate on the second (duplicate) delivery", async () => {
    const h = await buildProcessorHarness();

    const job = makeJob(
      PROCESS_WEBHOOK_JOB_NAME,
      succeededData as unknown as Record<string, unknown>,
    );

    await h.processor.process(job);
    await h.processor.process(job);

    // findOneAndUpdate is the write for appending the event + setting status.
    // It should only have been called on the first delivery.
    expect(h.paymentModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Property 33 — Gateway reference is the idempotency key
// Validates: Requirement 29.3
// ─────────────────────────────────────────────────────────────────────────────

describe("Property 33 — Gateway reference equals idempotencyKey on payment creation (Requirement 29.3)", () => {
  let service: PaymentsService;
  let paymentModel: { create: jest.Mock; findOne: jest.Mock };
  let countryModel: { findById: jest.Mock };

  const paystackStub = makeProviderStub("paystack");

  const activeCountry = {
    _id: countryId,
    currency: "NGN",
    gatewayPriority: ["paystack"],
  };

  const baseInput = {
    orderId: String(orderId),
    storeId: String(storeId),
    countryId: String(countryId),
    amountMinorUnits: 150000,
    customerEmail: "buyer@example.com",
    returnUrl: "https://shop.labi.ng/checkout/return",
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    countryModel = {
      findById: jest.fn().mockReturnValue(chain(activeCountry)),
    };

    paymentModel = {
      create: jest.fn(),
      findOne: jest.fn().mockReturnValue(chain(null)),
    };

    const registry: PaymentProviderRegistry = new Map([
      ["paystack", paystackStub],
    ]);

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentsService,
        {
          provide: getModelToken("AccountingPeriod"),
          useValue: { findOne: async () => null },
        },
        { provide: PAYMENT_PROVIDER_REGISTRY, useValue: registry },
        { provide: getModelToken(Payment.name), useValue: paymentModel },
        { provide: getModelToken(Country.name), useValue: countryModel },
        {
          provide: getModelToken(Order.name),
          useValue: { findById: jest.fn() },
        },
        {
          provide: getModelToken(User.name),
          useValue: { findById: jest.fn() },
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

    service = moduleRef.get(PaymentsService);
  });

  it("sets idempotencyKey equal to the gateway reference returned by provider.initiate", async () => {
    const gatewayReference = "ps_idem_key_001";

    (paystackStub.initiate as jest.Mock).mockResolvedValue({
      reference: gatewayReference,
      paymentUrl: `https://checkout.paystack.com/${gatewayReference}`,
    });

    const persistedDoc = {
      _id: new Types.ObjectId(),
      reference: gatewayReference,
    };
    paymentModel.create.mockResolvedValue(persistedDoc);

    await service.initiatePayment(baseInput);

    expect(paymentModel.create).toHaveBeenCalledTimes(1);
    const created = paymentModel.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(created["idempotencyKey"]).toBe(gatewayReference);
    expect(created["idempotencyKey"]).toBe(created["reference"]);
  });

  it("idempotencyKey equals reference for a Stripe provider too", async () => {
    countryModel.findById.mockReturnValue(
      chain({ _id: countryId, currency: "USD", gatewayPriority: ["stripe"] }),
    );

    const stripeStub = makeProviderStub("stripe");
    const stripeReference = "pi_stripe_idem_002";

    (stripeStub.initiate as jest.Mock).mockResolvedValue({
      reference: stripeReference,
      clientSecret: `${stripeReference}_secret_xyz`,
    });

    const persistedDoc = {
      _id: new Types.ObjectId(),
      reference: stripeReference,
    };
    paymentModel.create.mockResolvedValue(persistedDoc);

    // Rebuild service with a registry that includes Stripe.
    const registry: PaymentProviderRegistry = new Map([["stripe", stripeStub]]);

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentsService,
        {
          provide: getModelToken("AccountingPeriod"),
          useValue: { findOne: async () => null },
        },
        { provide: PAYMENT_PROVIDER_REGISTRY, useValue: registry },
        { provide: getModelToken(Payment.name), useValue: paymentModel },
        { provide: getModelToken(Country.name), useValue: countryModel },
        {
          provide: getModelToken(Order.name),
          useValue: { findById: jest.fn() },
        },
        {
          provide: getModelToken(User.name),
          useValue: { findById: jest.fn() },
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

    const stripeService = moduleRef.get(PaymentsService);
    await stripeService.initiatePayment(baseInput);

    expect(paymentModel.create).toHaveBeenCalledTimes(1);
    const created = paymentModel.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(created["idempotencyKey"]).toBe(stripeReference);
    expect(created["idempotencyKey"]).toBe(created["reference"]);
  });

  it("idempotencyKey equals reference for a Flutterwave provider", async () => {
    countryModel.findById.mockReturnValue(
      chain({
        _id: countryId,
        currency: "NGN",
        gatewayPriority: ["flutterwave"],
      }),
    );

    const flwStub = makeProviderStub("flutterwave");
    const flwReference = "FLW-MOCK-IDM-003";

    (flwStub.initiate as jest.Mock).mockResolvedValue({
      reference: flwReference,
      paymentUrl: `https://checkout.flutterwave.com/${flwReference}`,
    });

    paymentModel.create.mockResolvedValue({
      _id: new Types.ObjectId(),
      reference: flwReference,
    });

    const registry: PaymentProviderRegistry = new Map([
      ["flutterwave", flwStub],
    ]);

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentsService,
        {
          provide: getModelToken("AccountingPeriod"),
          useValue: { findOne: async () => null },
        },
        { provide: PAYMENT_PROVIDER_REGISTRY, useValue: registry },
        { provide: getModelToken(Payment.name), useValue: paymentModel },
        { provide: getModelToken(Country.name), useValue: countryModel },
        {
          provide: getModelToken(Order.name),
          useValue: { findById: jest.fn() },
        },
        {
          provide: getModelToken(User.name),
          useValue: { findById: jest.fn() },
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

    const flwService = moduleRef.get(PaymentsService);
    await flwService.initiatePayment(baseInput);

    expect(paymentModel.create).toHaveBeenCalledTimes(1);
    const created = paymentModel.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(created["idempotencyKey"]).toBe(flwReference);
    expect(created["idempotencyKey"]).toBe(created["reference"]);
  });
});
