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

import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { Types } from "mongoose";

import { PaymentsRefundController } from "./payments-refund.controller";
import { PaymentsService } from "./payments.service";
import { RefundPaymentDto } from "./dto/refund-payment.dto";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { PaymentDocument } from "./schemas/payment.schema";
import { ErrorCode } from "../../shared/types/error-codes";

/**
 * Unit tests for PaymentsRefundController — Task 24.2
 * Validates: Requirements 33.1, 33.2
 */

describe("PaymentsRefundController (Task 24.2)", () => {
  const paymentId = new Types.ObjectId().toHexString();
  const storeId = new Types.ObjectId().toHexString();

  /** Minimal RefundResult stub. */
  const makeRefundResult = (overrides: Record<string, unknown> = {}) => ({
    payment: { _id: paymentId, status: "refunded" } as unknown as PaymentDocument,
    refundReference: "ref_refund_001",
    refundStatus: "succeeded" as const,
    ...overrides,
  });

  /** Context builders */
  const financeCtx = (storeIds: string[] = [storeId]): ScopeContext => ({
    userId: "finance-user-1",
    companyId: "company-1",
    countryIds: [],
    storeIds,
    roles: ["finance"],
  });

  const superAdminCtx: ScopeContext = {
    userId: "root-user",
    companyId: "company-1",
    countryIds: [],
    storeIds: [],
    roles: ["super_admin"],
  };

  const customerCtx: ScopeContext = {
    userId: "customer-user-1",
    companyId: "company-1",
    countryIds: [],
    storeIds: [],
    roles: ["customer"],
  };

  let refundSpy: jest.Mock;
  let service: Partial<PaymentsService>;
  let controller: PaymentsRefundController;

  beforeEach(() => {
    refundSpy = jest.fn();
    service = { refund: refundSpy };
    controller = new PaymentsRefundController(service as PaymentsService);
  });

  // ── Happy-path tests ──────────────────────────────────────────────────────

  it("calls PaymentsService.refund with paymentId, amountMinorUnits, and reason (Requirement 33.2)", async () => {
    const dto: RefundPaymentDto = { amountMinorUnits: 50000, reason: "Customer request" };
    refundSpy.mockResolvedValue(makeRefundResult());

    await controller.refund(paymentId, dto, financeCtx());

    expect(refundSpy).toHaveBeenCalledTimes(1);
    expect(refundSpy).toHaveBeenCalledWith(
      { paymentId, amountMinorUnits: 50000, reason: "Customer request" },
      expect.objectContaining({ roles: ["finance"] }),
    );
  });

  it("returns the RefundResult from PaymentsService.refund (Requirement 33.2)", async () => {
    const dto: RefundPaymentDto = { amountMinorUnits: 10000 };
    const expected = makeRefundResult();
    refundSpy.mockResolvedValue(expected);

    const result = await controller.refund(paymentId, dto, superAdminCtx);

    expect(result).toBe(expected);
  });

  it("omits reason when dto.reason is undefined (Requirement 33.2)", async () => {
    const dto: RefundPaymentDto = { amountMinorUnits: 20000 };
    refundSpy.mockResolvedValue(makeRefundResult());

    await controller.refund(paymentId, dto, superAdminCtx);

    expect(refundSpy).toHaveBeenCalledWith(
      { paymentId, amountMinorUnits: 20000, reason: undefined },
      superAdminCtx,
    );
  });

  it("allows super_admin to initiate a refund regardless of store scope (Requirement 33.1)", async () => {
    const dto: RefundPaymentDto = { amountMinorUnits: 1 };
    refundSpy.mockResolvedValue(makeRefundResult());

    // No storeIds on super_admin — service should still be called
    await expect(controller.refund(paymentId, dto, superAdminCtx)).resolves.toBeDefined();
    expect(refundSpy).toHaveBeenCalledTimes(1);
  });

  it("allows finance role with matching storeId to initiate a refund (Requirement 33.1)", async () => {
    const dto: RefundPaymentDto = { amountMinorUnits: 75000 };
    refundSpy.mockResolvedValue(makeRefundResult());

    await expect(controller.refund(paymentId, dto, financeCtx([storeId]))).resolves.toBeDefined();
  });

  // ── Service-surfaced access control tests (Requirement 33.1) ─────────────

  it("propagates ForbiddenException from service when caller lacks scope (Requirement 33.1)", async () => {
    const dto: RefundPaymentDto = { amountMinorUnits: 10000 };
    refundSpy.mockRejectedValue(
      new ForbiddenException({
        code: ErrorCode.SCOPE_VIOLATION,
        message: "Caller's store scope does not include this payment's store",
      }),
    );

    await expect(controller.refund(paymentId, dto, financeCtx([]))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it("propagates NotFoundException from service when payment does not exist", async () => {
    const dto: RefundPaymentDto = { amountMinorUnits: 10000 };
    refundSpy.mockRejectedValue(
      new NotFoundException({ code: ErrorCode.NOT_FOUND, message: "Payment not found" }),
    );

    await expect(controller.refund(paymentId, dto, superAdminCtx)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  // ── Controller wiring / delegation tests ─────────────────────────────────

  it("passes the ScopeContext from @CurrentUser() directly to the service (Requirement 33.1)", async () => {
    const dto: RefundPaymentDto = { amountMinorUnits: 5000 };
    const ctx = financeCtx([storeId]);
    refundSpy.mockResolvedValue(makeRefundResult());

    await controller.refund(paymentId, dto, ctx);

    // Verify the exact ctx object was forwarded
    expect(refundSpy.mock.calls[0][1]).toBe(ctx);
  });

  it("passes the route :id param as paymentId to the service (Requirement 33.2)", async () => {
    const specificId = new Types.ObjectId().toHexString();
    const dto: RefundPaymentDto = { amountMinorUnits: 1000 };
    refundSpy.mockResolvedValue(makeRefundResult());

    await controller.refund(specificId, dto, superAdminCtx);

    expect(refundSpy.mock.calls[0][0]).toMatchObject({ paymentId: specificId });
  });

  it("does NOT allow customer role (service enforces 403, controller delegates)", async () => {
    const dto: RefundPaymentDto = { amountMinorUnits: 10000 };
    // The RolesGuard would block 'customer' at the guard level.
    // At the service level, missing store scope raises ForbiddenException.
    refundSpy.mockRejectedValue(
      new ForbiddenException({ code: ErrorCode.SCOPE_VIOLATION, message: "Forbidden" }),
    );

    await expect(controller.refund(paymentId, dto, customerCtx)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
