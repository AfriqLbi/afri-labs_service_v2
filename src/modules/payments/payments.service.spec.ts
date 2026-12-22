import "reflect-metadata";
import {
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import { getQueueToken } from "@nestjs/bullmq";
import { Test } from "@nestjs/testing";
import { Types } from "mongoose";
import { PaymentsService, ProviderLookupCountry } from "./payments.service";
import {
  PAYMENT_PROVIDER_REGISTRY,
  PaymentProviderRegistry,
} from "./payment-provider.registry";
import { PaymentProvider } from "./payment-provider.interface";
import { Payment } from "./schemas/payment.schema";
import { Country } from "../organisation/schemas/country.schema";
import { Order } from "../orders/schemas/order.schema";
import { User } from "../auth/schemas/user.schema";
import { AuditService } from "../../core/audit/audit.service";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

/** Build a minimal PaymentProvider stub with the given name. */
function makeStub(name: string): PaymentProvider {
  return {
    name: name as PaymentProvider["name"],
    initiate: jest.fn(),
    verify: jest.fn(),
    refund: jest.fn(),
    parseWebhook: jest.fn(),
  };
}

describe("PaymentsService", () => {
  let service: PaymentsService;
  let registry: PaymentProviderRegistry;

  const paystackStub = makeStub("paystack");
  const flutterwaveStub = makeStub("flutterwave");
  const stripeStub = makeStub("stripe");

  let paymentModel: { create: jest.Mock; findOne: jest.Mock };
  let countryModel: { findById: jest.Mock };
  let orderModel: { findById: jest.Mock };

  const orderId = new Types.ObjectId().toString();
  const storeId = new Types.ObjectId().toString();
  const countryId = new Types.ObjectId().toString();

  const baseInput = {
    orderId,
    storeId,
    countryId,
    amountMinorUnits: 150000,
    customerEmail: "guest@example.com",
    returnUrl: "https://shop.labi.ng/checkout/return",
    metadata: { orderId },
  };

  const activeCountry = {
    _id: countryId,
    currency: "NGN",
    gatewayPriority: ["paystack"],
  };

  beforeEach(async () => {
    registry = new Map<string, PaymentProvider>([
      ["paystack", paystackStub],
      ["flutterwave", flutterwaveStub],
      ["stripe", stripeStub],
    ]);

    paymentModel = {
      create: jest.fn(),
      findOne: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    };
    countryModel = {
      findById: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(activeCountry) }),
    };

    jest.clearAllMocks();
    // Re-seed default resolutions after clearAllMocks.
    countryModel.findById.mockReturnValue({
      exec: jest.fn().mockResolvedValue(activeCountry),
    });
    paymentModel.findOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue(null),
    });
    orderModel = {
      findById: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        PaymentsService,
        { provide: getModelToken('AccountingPeriod'), useValue: { findOne: async () => null } },        { provide: PAYMENT_PROVIDER_REGISTRY, useValue: registry },
        { provide: getModelToken(Payment.name), useValue: paymentModel },
        { provide: getModelToken(Country.name), useValue: countryModel },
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
      ],
    }).compile();

    service = moduleRef.get(PaymentsService);
  });

  // ─── getProviderForCountry: happy path ───────────────────────────────────

  it('returns PaystackProvider for gatewayPriority[0] = "paystack"', () => {
    const country: ProviderLookupCountry = { gatewayPriority: ["paystack"] };
    expect(service.getProviderForCountry(country)).toBe(paystackStub);
  });

  it('returns FlutterwaveProvider for gatewayPriority[0] = "flutterwave"', () => {
    const country: ProviderLookupCountry = {
      gatewayPriority: ["flutterwave", "stripe"],
    };
    expect(service.getProviderForCountry(country)).toBe(flutterwaveStub);
  });

  it('returns StripeProvider for gatewayPriority[0] = "stripe"', () => {
    const country: ProviderLookupCountry = { gatewayPriority: ["stripe"] };
    expect(service.getProviderForCountry(country)).toBe(stripeStub);
  });

  it("uses only the first entry in gatewayPriority", () => {
    // Even if stripe is listed first and paystack second, only stripe is used.
    const country: ProviderLookupCountry = {
      gatewayPriority: ["stripe", "paystack"],
    };
    expect(service.getProviderForCountry(country)).toBe(stripeStub);
  });

  // ─── getProviderForCountry: error cases ──────────────────────────────────

  it("throws UnprocessableEntityException for an unknown gateway name", () => {
    const country: ProviderLookupCountry = {
      gatewayPriority: ["unknown_gateway"],
    };
    expect(() => service.getProviderForCountry(country)).toThrow(
      UnprocessableEntityException,
    );
  });

  it("error message for unknown gateway includes the bad name", () => {
    const country: ProviderLookupCountry = { gatewayPriority: ["mystery_pay"] };
    expect(() => service.getProviderForCountry(country)).toThrow(/mystery_pay/);
  });

  it("throws UnprocessableEntityException when gatewayPriority is undefined", () => {
    const country: ProviderLookupCountry = {};
    expect(() => service.getProviderForCountry(country)).toThrow(
      UnprocessableEntityException,
    );
  });

  it("throws UnprocessableEntityException when gatewayPriority is an empty array", () => {
    const country: ProviderLookupCountry = { gatewayPriority: [] };
    expect(() => service.getProviderForCountry(country)).toThrow(
      UnprocessableEntityException,
    );
  });

  it("throws UnprocessableEntityException when gatewayPriority is null", () => {
    // Cast through unknown to simulate a document read with explicit null.
    const country = {
      gatewayPriority: null,
    } as unknown as ProviderLookupCountry;
    expect(() => service.getProviderForCountry(country)).toThrow(
      UnprocessableEntityException,
    );
  });

  // ─── initiatePayment: happy paths ────────────────────────────────────────

  it("initiates with the first-priority provider and persists an initiated Payment (redirect provider)", async () => {
    (paystackStub.initiate as jest.Mock).mockResolvedValue({
      reference: "ps_ref_001",
      paymentUrl: "https://checkout.paystack.com/ps_ref_001",
    });
    const persisted = { _id: new Types.ObjectId(), reference: "ps_ref_001" };
    paymentModel.create.mockResolvedValue(persisted);

    const result = await service.initiatePayment(baseInput);

    expect(paystackStub.initiate).toHaveBeenCalledTimes(1);
    expect(paystackStub.initiate).toHaveBeenCalledWith({
      orderId,
      amountMinorUnits: 150000,
      currency: "NGN",
      customerEmail: "guest@example.com",
      returnUrl: baseInput.returnUrl,
      metadata: { orderId },
    });

    expect(paymentModel.create).toHaveBeenCalledTimes(1);
    const created = paymentModel.create.mock.calls[0][0];
    expect(created).toMatchObject({
      provider: "paystack",
      reference: "ps_ref_001",
      idempotencyKey: "ps_ref_001",
      amountMinorUnits: 150000,
      currency: "NGN",
      status: "initiated",
    });
    expect(String(created.orderId)).toBe(orderId);
    expect(String(created.storeId)).toBe(storeId);
    expect(String(created.countryId)).toBe(countryId);
    expect(created.orderId).toBeInstanceOf(Types.ObjectId);
    expect(created.storeId).toBeInstanceOf(Types.ObjectId);
    expect(created.countryId).toBeInstanceOf(Types.ObjectId);

    expect(result.payment).toBe(persisted);
    expect(result.paymentUrl).toBe("https://checkout.paystack.com/ps_ref_001");
    expect(result.clientSecret).toBeUndefined();
  });

  it('returns clientSecret for a Stripe-first country and records provider "stripe"', async () => {
    (stripeStub.initiate as jest.Mock).mockResolvedValue({
      reference: "pi_stripe_77",
      clientSecret: "pi_stripe_77_secret_xyz",
    });
    const persisted = { _id: new Types.ObjectId(), reference: "pi_stripe_77" };
    paymentModel.create.mockResolvedValue(persisted);

    countryModel.findById.mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        _id: countryId,
        currency: "USD",
        gatewayPriority: ["stripe", "paystack"],
      }),
    });

    const result = await service.initiatePayment(baseInput);

    expect(stripeStub.initiate).toHaveBeenCalledTimes(1);
    expect(stripeStub.initiate).toHaveBeenCalledWith(
      expect.objectContaining({ currency: "USD", amountMinorUnits: 150000 }),
    );
    expect(paystackStub.initiate).not.toHaveBeenCalled();

    const created = paymentModel.create.mock.calls[0][0];
    expect(created.provider).toBe("stripe");
    expect(created.currency).toBe("USD");

    expect(result.payment).toBe(persisted);
    expect(result.clientSecret).toBe("pi_stripe_77_secret_xyz");
    expect(result.paymentUrl).toBeUndefined();
  });

  it("defaults metadata to an empty object when omitted", async () => {
    (paystackStub.initiate as jest.Mock).mockResolvedValue({
      reference: "ps_ref_002",
      paymentUrl: "https://checkout.paystack.com/ps_ref_002",
    });
    paymentModel.create.mockResolvedValue({ _id: new Types.ObjectId() });

    await service.initiatePayment({ ...baseInput, metadata: undefined });

    expect(paystackStub.initiate).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: {} }),
    );
  });

  // ─── initiatePayment: error cases ────────────────────────────────────────

  it("throws UnprocessableEntityException when the country has no gateway", async () => {
    countryModel.findById.mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        _id: countryId,
        currency: "NGN",
        gatewayPriority: [],
      }),
    });

    await expect(service.initiatePayment(baseInput)).rejects.toThrow(
      UnprocessableEntityException,
    );
    expect(paystackStub.initiate).not.toHaveBeenCalled();
    expect(paymentModel.create).not.toHaveBeenCalled();
  });

  it("throws UnprocessableEntityException when the gateway name is unknown", async () => {
    countryModel.findById.mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        _id: countryId,
        currency: "NGN",
        gatewayPriority: ["mystery_pay"],
      }),
    });

    await expect(service.initiatePayment(baseInput)).rejects.toThrow(
      UnprocessableEntityException,
    );
    expect(paystackStub.initiate).not.toHaveBeenCalled();
    expect(paymentModel.create).not.toHaveBeenCalled();
  });

  it("throws NotFoundException when the country does not exist and never calls initiate", async () => {
    countryModel.findById.mockReturnValue({
      exec: jest.fn().mockResolvedValue(null),
    });

    await expect(service.initiatePayment(baseInput)).rejects.toThrow(
      NotFoundException,
    );
    expect(paystackStub.initiate).not.toHaveBeenCalled();
    expect(stripeStub.initiate).not.toHaveBeenCalled();
    expect(paymentModel.create).not.toHaveBeenCalled();
  });

  // ─── initiatePayment: duplicate-key tolerance ────────────────────────────

  it("returns the pre-existing Payment document when create hits a duplicate key (webhook race)", async () => {
    (paystackStub.initiate as jest.Mock).mockResolvedValue({
      reference: "ps_ref_003",
      paymentUrl: "https://checkout.paystack.com/ps_ref_003",
    });

    const duplicateError = Object.assign(
      new Error(
        "E11000 duplicate key error collection: payments index: idempotencyKey",
      ),
      { code: 11000 },
    );
    paymentModel.create.mockRejectedValue(duplicateError);

    const existing = {
      _id: new Types.ObjectId(),
      reference: "ps_ref_003",
      status: "succeeded",
    };
    paymentModel.findOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue(existing),
    });

    const result = await service.initiatePayment(baseInput);

    expect(paystackStub.initiate).toHaveBeenCalledTimes(1);
    expect(paymentModel.create).toHaveBeenCalledTimes(1);
    expect(paymentModel.findOne).toHaveBeenCalledWith({
      idempotencyKey: "ps_ref_003",
    });
    expect(result.payment).toBe(existing);
    expect(result.paymentUrl).toBe("https://checkout.paystack.com/ps_ref_003");
  });

  it("rethrows non-duplicate create errors", async () => {
    (paystackStub.initiate as jest.Mock).mockResolvedValue({
      reference: "ps_ref_004",
      paymentUrl: "https://checkout.paystack.com/ps_ref_004",
    });
    paymentModel.create.mockRejectedValue(new Error("connection refused"));

    await expect(service.initiatePayment(baseInput)).rejects.toThrow(
      "connection refused",
    );
  });

  // ─── refund() ─────────────────────────────────────────────────────────────

  describe("refund()", () => {
    const paymentId = new Types.ObjectId().toString();
    const refundStoreId = new Types.ObjectId();
    const refundCountryId = new Types.ObjectId();

    /** A succeeded payment with no prior refunds, total 10000 minor units. */
    function makePayment(overrides: Record<string, unknown> = {}) {
      return {
        _id: new Types.ObjectId(),
        orderId: new Types.ObjectId(),
        storeId: refundStoreId,
        countryId: refundCountryId,
        provider: "paystack",
        reference: "ps_ref_refund_001",
        amountMinorUnits: 10000,
        currency: "NGN",
        status: "succeeded",
        refunds: [],
        ...overrides,
      };
    }

    /** ScopeContext for a super_admin caller. */
    const superAdminCtx: Parameters<typeof service.refund>[1] = {
      userId: new Types.ObjectId().toString(),
      companyId: new Types.ObjectId().toString(),
      countryIds: [],
      storeIds: [],
      roles: ["super_admin"],
    };

    /** ScopeContext for a scoped staff caller whose storeIds include refundStoreId. */
    function scopedCtx(extraStoreIds: string[] = []) {
      return {
        userId: new Types.ObjectId().toString(),
        companyId: new Types.ObjectId().toString(),
        countryIds: [],
        storeIds: [String(refundStoreId), ...extraStoreIds],
        roles: ["store_manager" as const],
      };
    }

    /** ScopeContext for a caller whose storeIds do NOT include refundStoreId. */
    const outOfScopeCtx = {
      userId: new Types.ObjectId().toString(),
      companyId: new Types.ObjectId().toString(),
      countryIds: [],
      storeIds: [new Types.ObjectId().toString()],
      roles: ["store_manager" as const],
    };

    function wireModels(
      payment: ReturnType<typeof makePayment> | null,
      updatedPayment?: ReturnType<typeof makePayment>,
    ) {
      (paymentModel as unknown as Record<string, jest.Mock>).findById = jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(payment) });

      (paymentModel as unknown as Record<string, jest.Mock>).findByIdAndUpdate =
        jest.fn().mockReturnValue({
          exec: jest
            .fn()
            .mockResolvedValue(updatedPayment ?? { ...payment, refunds: [] }),
        });

      countryModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          gatewayPriority: ["paystack"],
          currency: "NGN",
        }),
      });
    }

    beforeEach(() => {
      (paystackStub.refund as jest.Mock).mockResolvedValue({
        refundReference: "ps_refund_ref_001",
        status: "succeeded",
        amountMinorUnits: 10000,
      });
    });

    // ── happy path: full refund ────────────────────────────────────────────

    it("full refund: returns updated payment, refundReference and status", async () => {
      const payment = makePayment({ status: "succeeded", refunds: [] });
      const updated = makePayment({
        status: "refunded",
        refunds: [{ refundId: "ps_refund_ref_001", amountMinorUnits: 10000 }],
      });
      wireModels(payment, updated);

      const result = await service.refund(
        { paymentId, amountMinorUnits: 10000, reason: "customer request" },
        superAdminCtx,
      );

      expect(result.refundReference).toBe("ps_refund_ref_001");
      expect(result.refundStatus).toBe("succeeded");
      expect(result.payment).toBe(updated);
    });

    it("full refund: sets payment status to refunded when cumulative amount >= payment amount", async () => {
      const payment = makePayment({
        status: "succeeded",
        amountMinorUnits: 10000,
        refunds: [],
      });
      wireModels(payment);

      await service.refund(
        { paymentId, amountMinorUnits: 10000 },
        superAdminCtx,
      );

      const updateCall = (paymentModel as unknown as Record<string, jest.Mock>)
        .findByIdAndUpdate.mock.calls[0];
      expect(updateCall[1].$set.status).toBe("refunded");
    });

    // ── happy path: partial refund ─────────────────────────────────────────

    it("partial refund: sets status to partially_refunded when cumulative amount < payment amount", async () => {
      const payment = makePayment({
        status: "succeeded",
        amountMinorUnits: 10000,
        refunds: [],
      });
      wireModels(payment);

      await service.refund(
        { paymentId, amountMinorUnits: 4000 },
        superAdminCtx,
      );

      const updateCall = (paymentModel as unknown as Record<string, jest.Mock>)
        .findByIdAndUpdate.mock.calls[0];
      expect(updateCall[1].$set.status).toBe("partially_refunded");
    });

    it("partial refund: accumulates prior refunds when computing new status", async () => {
      // 6000 already refunded, adding 4000 makes 10000 >= 10000 → 'refunded'
      const payment = makePayment({
        status: "partially_refunded",
        amountMinorUnits: 10000,
        refunds: [{ refundId: "prior_ref", amountMinorUnits: 6000 }],
      });
      wireModels(payment);

      await service.refund(
        { paymentId, amountMinorUnits: 4000 },
        superAdminCtx,
      );

      const updateCall = (paymentModel as unknown as Record<string, jest.Mock>)
        .findByIdAndUpdate.mock.calls[0];
      expect(updateCall[1].$set.status).toBe("refunded");
    });

    it("calls provider.refund with correct reference, amount, and reason", async () => {
      const payment = makePayment();
      wireModels(payment);

      await service.refund(
        { paymentId, amountMinorUnits: 5000, reason: "defective item" },
        superAdminCtx,
      );

      expect(paystackStub.refund).toHaveBeenCalledWith(
        payment.reference,
        5000,
        "defective item",
      );
    });

    it("uses provider from getProviderForCountry() (not raw registry lookup)", async () => {
      const payment = makePayment({ provider: "paystack" });
      wireModels(payment);

      // Set up country to return flutterwave as priority, to verify we look up
      // by country not by payment.provider directly.
      countryModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          gatewayPriority: ["flutterwave"],
          currency: "NGN",
        }),
      });

      (flutterwaveStub.refund as jest.Mock).mockResolvedValue({
        refundReference: "fw_refund_ref_001",
        status: "pending",
        amountMinorUnits: 5000,
      });

      const result = await service.refund(
        { paymentId, amountMinorUnits: 5000 },
        superAdminCtx,
      );

      expect(flutterwaveStub.refund).toHaveBeenCalled();
      expect(paystackStub.refund).not.toHaveBeenCalled();
      expect(result.refundReference).toBe("fw_refund_ref_001");
    });

    // ── scope rejection ────────────────────────────────────────────────────

    it("throws ForbiddenException (SCOPE_VIOLATION) when caller is not super_admin and storeId is out of scope", async () => {
      const { ForbiddenException } = await import("@nestjs/common");
      const payment = makePayment();
      wireModels(payment);

      await expect(
        service.refund({ paymentId, amountMinorUnits: 1000 }, outOfScopeCtx),
      ).rejects.toThrow(ForbiddenException);
    });

    it("allows access when caller is not super_admin but storeId is in scope", async () => {
      const payment = makePayment();
      wireModels(payment);

      await expect(
        service.refund({ paymentId, amountMinorUnits: 1000 }, scopedCtx()),
      ).resolves.toBeDefined();
    });

    it("allows super_admin regardless of storeIds", async () => {
      const payment = makePayment();
      wireModels(payment);

      await expect(
        service.refund({ paymentId, amountMinorUnits: 1000 }, superAdminCtx),
      ).resolves.toBeDefined();
    });

    // ── invalid status rejection ───────────────────────────────────────────

    it("throws UnprocessableEntityException (CONFLICT) when payment status is 'initiated'", async () => {
      const { UnprocessableEntityException } = await import("@nestjs/common");
      const payment = makePayment({ status: "initiated" });
      wireModels(payment);

      await expect(
        service.refund({ paymentId, amountMinorUnits: 1000 }, superAdminCtx),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it("throws UnprocessableEntityException (CONFLICT) when payment status is 'failed'", async () => {
      const { UnprocessableEntityException } = await import("@nestjs/common");
      const payment = makePayment({ status: "failed" });
      wireModels(payment);

      await expect(
        service.refund({ paymentId, amountMinorUnits: 1000 }, superAdminCtx),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it("allows refund when payment status is 'partially_refunded'", async () => {
      const payment = makePayment({
        status: "partially_refunded",
        refunds: [{ refundId: "prior", amountMinorUnits: 1000 }],
      });
      wireModels(payment);

      await expect(
        service.refund({ paymentId, amountMinorUnits: 1000 }, superAdminCtx),
      ).resolves.toBeDefined();
    });

    // ── amount = 0 rejection ───────────────────────────────────────────────

    it("throws BadRequestException (VALIDATION_ERROR) when amountMinorUnits is 0", async () => {
      const { BadRequestException } = await import("@nestjs/common");
      const payment = makePayment();
      wireModels(payment);

      await expect(
        service.refund({ paymentId, amountMinorUnits: 0 }, superAdminCtx),
      ).rejects.toThrow(BadRequestException);
    });

    it("throws BadRequestException (VALIDATION_ERROR) when amountMinorUnits is negative", async () => {
      const { BadRequestException } = await import("@nestjs/common");
      const payment = makePayment();
      wireModels(payment);

      await expect(
        service.refund({ paymentId, amountMinorUnits: -500 }, superAdminCtx),
      ).rejects.toThrow(BadRequestException);
    });

    // ── 404 when payment not found ─────────────────────────────────────────

    it("throws NotFoundException when payment does not exist", async () => {
      wireModels(null);

      await expect(
        service.refund({ paymentId, amountMinorUnits: 1000 }, superAdminCtx),
      ).rejects.toThrow(NotFoundException);
    });

    // ── audit and notification are enqueued ───────────────────────────────

    it("calls AuditService.enqueue with action refund_issued", async () => {
      const payment = makePayment();
      wireModels(payment);

      const moduleRef = service["auditService"] as unknown as {
        enqueue: jest.Mock;
      };
      moduleRef.enqueue.mockReset();

      await service.refund(
        { paymentId, amountMinorUnits: 10000 },
        superAdminCtx,
      );

      expect(moduleRef.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({ action: "refund_issued", entity: "Payment" }),
      );
    });
  });
});
