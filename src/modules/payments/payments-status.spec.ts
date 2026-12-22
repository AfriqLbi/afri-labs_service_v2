import "reflect-metadata";
// Mock @nestjs/jwt before any imports that transitively load it,
// because its ESM-only dist fails under ts-jest's CJS transform.
jest.mock("@nestjs/jwt", () => ({
  JwtService: class MockJwtService {
    async verifyAsync(_token: string) {
      return {};
    }
    decode(_token: string) {
      return {};
    }
  },
}));

import {
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { Model, Types } from "mongoose";

import { PaymentsService } from "./payments.service";
import { PaymentsStatusController } from "./payments-status.controller";
import { PaymentProviderRegistry } from "./payment-provider.registry";
import { PaymentProvider, VerifyResult } from "./payment-provider.interface";
import { PaymentDocument, PaymentStatus } from "./schemas/payment.schema";
import { CountryDocument } from "../organisation/schemas/country.schema";
import { OrderDocument } from "../orders/schemas/order.schema";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { ErrorCode } from "../../shared/types/error-codes";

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

/** Extract the machine-readable code carried on a NestJS HTTP exception. */
function exceptionCode(err: unknown): string | undefined {
  const response = (err as { getResponse?: () => unknown }).getResponse?.() as
    { code?: string } | string | undefined;
  if (typeof response === "string") return undefined;
  return response?.code;
}

describe("PaymentsService.getPaymentStatus (Task 23.5)", () => {
  const reference = "ps_ref_status_001";
  const orderId = new Types.ObjectId();
  const storeId = new Types.ObjectId();
  const customerId = new Types.ObjectId();

  let registry: PaymentProviderRegistry;
  let paystackStub: PaymentProvider;
  let paymentModel: {
    findOne: jest.Mock;
    findOneAndUpdate: jest.Mock;
    updateOne: jest.Mock;
    update: jest.Mock;
  };
  let countryModel: { findById: jest.Mock };
  let orderModel: { findById: jest.Mock };
  let service: PaymentsService;

  /** Persisted Payment stub for the happy-path fixtures. */
  const makePayment = (
    overrides: Partial<Record<string, unknown>> = {},
  ): PaymentDocument =>
    ({
      orderId,
      storeId,
      provider: "paystack",
      reference,
      status: "pending",
      ...overrides,
    }) as unknown as PaymentDocument;

  /** Parent Order stub: customer-owned by default. */
  const makeOrder = (
    overrides: Partial<Record<string, unknown>> = {},
  ): OrderDocument =>
    ({
      _id: orderId,
      storeId,
      customerId,
      guestEmail: null,
      ...overrides,
    }) as unknown as OrderDocument;

  const customerCtx = (userId = String(customerId)): ScopeContext => ({
    userId,
    companyId: "company-1",
    countryIds: [],
    storeIds: [],
    roles: ["customer"],
  });

  const staffCtx = (storeIds: string[] = []): ScopeContext => ({
    userId: "staff-user-1",
    companyId: "company-1",
    countryIds: [],
    storeIds,
    roles: ["store_manager"],
  });

  const superAdminCtx: ScopeContext = {
    userId: "root-user",
    companyId: "company-1",
    countryIds: [],
    storeIds: [],
    roles: ["super_admin"],
  };

  const verifyResult: VerifyResult = {
    reference,
    status: "pending",
    amountMinorUnits: 150000,
    currency: "NGN",
  };

  /** Wire a fresh service with the given model resolutions. */
  const buildService = (
    opts: {
      payment?: PaymentDocument | null;
      order?: OrderDocument | null;
      registryEntries?: Map<string, PaymentProvider>;
    } = {},
  ): void => {
    registry =
      opts.registryEntries ??
      new Map<string, PaymentProvider>([["paystack", paystackStub]]);

    paymentModel = {
      findOne: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(opts.payment ?? null),
      }),
      // Mutation surface — present on the stub purely so the read-only
      // assertion below can prove they are never invoked (Requirement 31.1).
      findOneAndUpdate: jest.fn(),
      updateOne: jest.fn(),
      update: jest.fn(),
    };
    countryModel = { findById: jest.fn() };
    orderModel = {
      findById: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(opts.order ?? null),
      }),
    };

    service = new PaymentsService(
      registry,
      paymentModel as unknown as Model<PaymentDocument>,
      countryModel as unknown as Model<CountryDocument>,
      orderModel as unknown as Model<OrderDocument>,
      { findById: jest.fn() } as never,
      { findOne: async () => null } as never,
      { enqueue: jest.fn() } as never,
      { add: jest.fn() } as never,
    );
  };

  beforeEach(() => {
    paystackStub = makeStub("paystack");
    (paystackStub.verify as jest.Mock).mockResolvedValue({
      ...verifyResult,
    });
  });

  it("returns the provider verify result merged with paymentStatus for the order owner", async () => {
    buildService({ payment: makePayment(), order: makeOrder() });

    const result = await service.getPaymentStatus(
      reference,
      customerCtx(String(customerId)),
    );

    expect(result).toEqual({
      ...verifyResult,
      paymentStatus: "pending" satisfies PaymentStatus,
    });
    expect(paymentModel.findOne).toHaveBeenCalledWith({ reference });
    expect(orderModel.findById).toHaveBeenCalledWith(orderId);
    expect(paystackStub.verify).toHaveBeenCalledTimes(1);
    expect(paystackStub.verify).toHaveBeenCalledWith(reference);
  });

  it("is strictly read-only: never mutates the Payment document (Requirement 31.1)", async () => {
    buildService({ payment: makePayment(), order: makeOrder() });

    await service.getPaymentStatus(reference, customerCtx(String(customerId)));

    expect(paymentModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(paymentModel.updateOne).not.toHaveBeenCalled();
    expect(paymentModel.update).not.toHaveBeenCalled();
  });

  it("allows super_admin regardless of store scope", async () => {
    buildService({ payment: makePayment(), order: makeOrder() });

    await expect(
      service.getPaymentStatus(reference, superAdminCtx),
    ).resolves.toEqual({
      ...verifyResult,
      paymentStatus: "pending",
    });
    expect(paystackStub.verify).toHaveBeenCalledTimes(1);
  });

  it("allows staff whose storeIds include the order store", async () => {
    buildService({ payment: makePayment(), order: makeOrder() });

    await expect(
      service.getPaymentStatus(reference, staffCtx([String(storeId)])),
    ).resolves.toEqual({ ...verifyResult, paymentStatus: "pending" });
    expect(paystackStub.verify).toHaveBeenCalledTimes(1);
  });

  it("rejects staff outside the store scope with 403 SCOPE_VIOLATION", async () => {
    buildService({ payment: makePayment(), order: makeOrder() });

    await expect(
      service.getPaymentStatus(reference, staffCtx(["some-other-store"])),
    ).rejects.toThrow(ForbiddenException);

    await service
      .getPaymentStatus(reference, staffCtx(["some-other-store"]))
      .catch((err: unknown) => {
        expect(exceptionCode(err)).toBe(ErrorCode.SCOPE_VIOLATION);
      });

    expect(paystackStub.verify).not.toHaveBeenCalled();
  });

  it("rejects a customer whose userId is not the order owner with 403 SCOPE_VIOLATION", async () => {
    buildService({ payment: makePayment(), order: makeOrder() });

    await expect(
      service.getPaymentStatus(reference, customerCtx("someone-else")),
    ).rejects.toThrow(ForbiddenException);

    await service
      .getPaymentStatus(reference, customerCtx("someone-else"))
      .catch((err: unknown) => {
        expect(exceptionCode(err)).toBe(ErrorCode.SCOPE_VIOLATION);
      });

    expect(paystackStub.verify).not.toHaveBeenCalled();
  });

  it("throws NotFoundException when no Payment carries the reference", async () => {
    buildService({ payment: null, order: makeOrder() });

    await expect(
      service.getPaymentStatus(reference, superAdminCtx),
    ).rejects.toThrow(NotFoundException);
    expect(orderModel.findById).not.toHaveBeenCalled();
    expect(paystackStub.verify).not.toHaveBeenCalled();
  });

  it("throws NotFoundException when the parent Order is missing", async () => {
    buildService({ payment: makePayment(), order: null });

    await expect(
      service.getPaymentStatus(reference, superAdminCtx),
    ).rejects.toThrow(NotFoundException);
    expect(paystackStub.verify).not.toHaveBeenCalled();
  });

  it("throws UnprocessableEntityException when the recorded provider is unknown", async () => {
    buildService({
      payment: makePayment({ provider: "mystery_gateway" }),
      order: makeOrder(),
    });

    await expect(
      service.getPaymentStatus(reference, superAdminCtx),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(paystackStub.verify).not.toHaveBeenCalled();
  });

  it("propagates provider.verify failures", async () => {
    buildService({ payment: makePayment(), order: makeOrder() });
    (paystackStub.verify as jest.Mock).mockRejectedValue(
      new Error("gateway unreachable"),
    );

    await expect(
      service.getPaymentStatus(reference, superAdminCtx),
    ).rejects.toThrow("gateway unreachable");
  });

  it("serves guest orders to the order owner path only via authenticated access (guest-owned order has customerId null)", async () => {
    // Guest orders carry customerId = null; a customer-scoped caller must be
    // rejected because ownership cannot be established.
    buildService({
      payment: makePayment(),
      order: makeOrder({ customerId: null, guestEmail: "guest@example.com" }),
    });

    await expect(
      service.getPaymentStatus(reference, customerCtx(String(customerId))),
    ).rejects.toThrow(ForbiddenException);
  });
});

describe("PaymentsStatusController (Task 23.5)", () => {
  it("delegates to PaymentsService.getPaymentStatus with (reference, ctx) and returns its result", async () => {
    const ctx: ScopeContext = {
      userId: "user-1",
      companyId: "company-1",
      countryIds: [],
      storeIds: [],
      roles: ["super_admin"],
    };
    const delegated = {
      reference: "ps_ref_status_001",
      status: "succeeded" as const,
      amountMinorUnits: 150000,
      currency: "NGN",
      paymentStatus: "pending" as PaymentStatus,
    };

    const paymentsService = {
      getPaymentStatus: jest.fn().mockResolvedValue(delegated),
    } as unknown as PaymentsService;

    const controller = new PaymentsStatusController(paymentsService);
    const result = await controller.getStatus("ps_ref_status_001", ctx);

    expect(result).toBe(delegated);
    expect(paymentsService.getPaymentStatus).toHaveBeenCalledTimes(1);
    expect(paymentsService.getPaymentStatus).toHaveBeenCalledWith(
      "ps_ref_status_001",
      ctx,
    );
  });
});
