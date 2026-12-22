/**
 * Property 34 — Only privileged roles may issue refunds
 *
 * Validates: Requirements 33.3
 *
 * For every role in ['customer', 'guest']: calling refund() with that role
 * and storeId NOT in scope must throw ForbiddenException.
 *
 * For every role in ['super_admin', 'store_manager', 'store_staff']: calling
 * refund() with matching storeId scope must succeed (not throw).
 *
 * super_admin must succeed regardless of storeIds (empty array).
 */
import "reflect-metadata";
import { ForbiddenException } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import { getQueueToken } from "@nestjs/bullmq";
import { Test } from "@nestjs/testing";
import { Types } from "mongoose";
import { PaymentsService } from "./payments.service";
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
import { ScopeContext, UserRole } from "../../shared/types/scope-context.types";

function makeStub(name: string): PaymentProvider {
  return {
    name: name as PaymentProvider["name"],
    initiate: jest.fn(),
    verify: jest.fn(),
    refund: jest.fn(),
    parseWebhook: jest.fn(),
  };
}

describe("PaymentsService — Property 34: Only privileged roles may issue refunds", () => {
  let service: PaymentsService;

  const paystackStub = makeStub("paystack");

  const refundStoreId = new Types.ObjectId();
  const refundCountryId = new Types.ObjectId();
  const paymentId = new Types.ObjectId().toString();

  /** A succeeded payment belonging to refundStoreId. */
  const basePayment = {
    _id: new Types.ObjectId(),
    orderId: new Types.ObjectId(),
    storeId: refundStoreId,
    countryId: refundCountryId,
    provider: "paystack",
    reference: "ps_prop34_ref",
    amountMinorUnits: 10000,
    currency: "NGN",
    status: "succeeded",
    refunds: [],
  };

  let paymentModel: Record<string, jest.Mock>;
  let countryModel: { findById: jest.Mock };

  beforeEach(async () => {
    const registry: PaymentProviderRegistry = new Map([
      ["paystack", paystackStub],
    ]);

    paymentModel = {
      create: jest.fn(),
      findOne: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      findById: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(basePayment) }),
      findByIdAndUpdate: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          ...basePayment,
          status: "refunded",
          refunds: [{ refundId: "ps_prop34_refund", amountMinorUnits: 10000 }],
        }),
      }),
    };

    countryModel = {
      findById: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: refundCountryId,
          currency: "NGN",
          gatewayPriority: ["paystack"],
        }),
      }),
    };

    jest.clearAllMocks();

    // Re-seed stubs after clearAllMocks.
    (paystackStub.refund as jest.Mock).mockResolvedValue({
      refundReference: "ps_prop34_refund",
      status: "succeeded",
      amountMinorUnits: 10000,
    });
    paymentModel.findById.mockReturnValue({
      exec: jest.fn().mockResolvedValue(basePayment),
    });
    paymentModel.findByIdAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        ...basePayment,
        status: "refunded",
        refunds: [{ refundId: "ps_prop34_refund", amountMinorUnits: 10000 }],
      }),
    });
    countryModel.findById.mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        _id: refundCountryId,
        currency: "NGN",
        gatewayPriority: ["paystack"],
      }),
    });

    const moduleRef = await Test.createTestingModule({
      providers: [
        PaymentsService,
        { provide: getModelToken('AccountingPeriod'), useValue: { findOne: async () => null } },        { provide: PAYMENT_PROVIDER_REGISTRY, useValue: registry },
        { provide: getModelToken(Payment.name), useValue: paymentModel },
        { provide: getModelToken(Country.name), useValue: countryModel },
        {
          provide: getModelToken(Order.name),
          useValue: { findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }) },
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
      ],
    }).compile();

    service = moduleRef.get(PaymentsService);
  });

  // ─── Helper to build a ScopeContext ─────────────────────────────────────

  function makeCtx(
    role: UserRole,
    storeIds: string[],
  ): ScopeContext {
    return {
      userId: new Types.ObjectId().toString(),
      companyId: new Types.ObjectId().toString(),
      countryIds: [],
      storeIds,
      roles: [role],
    };
  }

  // ─── Unprivileged roles: must throw ForbiddenException ───────────────────

  /**
   * Property: for every role in ['customer'] with storeId NOT in scope,
   * refund() must throw ForbiddenException.
   *
   * ('guest' is not a UserRole in the codebase; the unprivileged case is
   * represented by 'customer' — the only non-staff role — with an out-of-scope
   * storeIds list.)
   */
  const unprivilegedRoles: UserRole[] = ["customer"];

  for (const role of unprivilegedRoles) {
    it(`throws ForbiddenException for role='${role}' when storeId is NOT in scope`, async () => {
      // Provide a storeIds list that does NOT include refundStoreId.
      const outOfScopeStoreIds = [new Types.ObjectId().toString()];
      const ctx = makeCtx(role, outOfScopeStoreIds);

      await expect(
        service.refund({ paymentId, amountMinorUnits: 1000 }, ctx),
      ).rejects.toThrow(ForbiddenException);
    });
  }

  // ─── Privileged roles with matching storeId: must succeed ────────────────

  const scopedPrivilegedRoles: UserRole[] = ["store_manager", "store_staff"];

  for (const role of scopedPrivilegedRoles) {
    it(`does NOT throw for role='${role}' when storeId IS in scope`, async () => {
      const ctx = makeCtx(role, [String(refundStoreId)]);

      await expect(
        service.refund({ paymentId, amountMinorUnits: 1000 }, ctx),
      ).resolves.toBeDefined();
    });
  }

  // ─── super_admin: must succeed regardless of storeIds ────────────────────

  it("does NOT throw for role='super_admin' with an empty storeIds array", async () => {
    const ctx = makeCtx("super_admin", []);

    await expect(
      service.refund({ paymentId, amountMinorUnits: 1000 }, ctx),
    ).resolves.toBeDefined();
  });

  it("does NOT throw for role='super_admin' even when storeId is NOT in storeIds", async () => {
    const ctx = makeCtx("super_admin", [new Types.ObjectId().toString()]);

    await expect(
      service.refund({ paymentId, amountMinorUnits: 1000 }, ctx),
    ).resolves.toBeDefined();
  });

  // ─── Cross-cutting: out-of-scope staff still forbidden ───────────────────

  it("throws ForbiddenException for role='store_manager' when storeId is NOT in scope", async () => {
    const ctx = makeCtx("store_manager", [new Types.ObjectId().toString()]);

    await expect(
      service.refund({ paymentId, amountMinorUnits: 1000 }, ctx),
    ).rejects.toThrow(ForbiddenException);
  });

  it("throws ForbiddenException for role='store_staff' when storeId is NOT in scope", async () => {
    const ctx = makeCtx("store_staff", [new Types.ObjectId().toString()]);

    await expect(
      service.refund({ paymentId, amountMinorUnits: 1000 }, ctx),
    ).rejects.toThrow(ForbiddenException);
  });
});
