// @nestjs/jwt must be mocked before any import that transitively pulls it in,
// because its ESM-only dist fails under ts-jest's CJS transform.
jest.mock("@nestjs/jwt", () => ({
  JwtService: class MockJwtService {
    decode(_token: string): unknown {
      return {};
    }
    async verifyAsync(_token: string, _opts?: unknown): Promise<unknown> {
      return {};
    }
  },
  JwtModule: { register: jest.fn() },
}));

import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { Request } from "express";

import { OrdersController } from "./orders.controller";
import { OrdersService } from "./orders.service";
import { CreateOrderDto } from "./dto/create-order.dto";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { ErrorCode } from "../../shared/types/error-codes";

type RouteRequest = Request & {
  guestUser?: { orderId: string; guestToken: string };
  scopeContext?: ScopeContext;
};

function makeCtx(overrides: Partial<ScopeContext> = {}): ScopeContext {
  return {
    userId: "customer-user-id",
    companyId: "company-1",
    countryIds: ["country-1"],
    storeIds: ["store-1"],
    roles: ["customer"],
    ...overrides,
  };
}

function makeCreateDto(
  overrides: Partial<CreateOrderDto> = {},
): CreateOrderDto {
  return {
    storeId: "507f1f77bcf86cd799439011",
    countryId: "507f1f77bcf86cd799439012",
    guestEmail: "guest@example.com",
    lines: [
      {
        variantId: "507f1f77bcf86cd799439013",
        storeProductId: "507f1f77bcf86cd799439014",
        qty: 1,
      },
    ],
    ...overrides,
  } as CreateOrderDto;
}

function makeOrderDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: "order-id",
    orderNumber: "LAG-20240115-0001",
    status: "pending_payment",
    guestTokenHash: "$2b$10$hash",
    toObject() {
      return {
        _id: this._id,
        orderNumber: this.orderNumber,
        status: this.status,
        guestTokenHash: this.guestTokenHash,
      };
    },
    ...overrides,
  };
}

describe("OrdersController (Task 21.4)", () => {
  let controller: OrdersController;
  let ordersService: {
    createOrder: jest.Mock;
    findOrderForCaller: jest.Mock;
    findOrderForGuest: jest.Mock;
    cancelOrderForCaller: jest.Mock;
  };

  beforeEach(async () => {
    ordersService = {
      createOrder: jest.fn(),
      findOrderForCaller: jest.fn(),
      findOrderForGuest: jest.fn(),
      cancelOrderForCaller: jest.fn(),
    };

    controller = new OrdersController(
      ordersService as unknown as OrdersService,
      {} as unknown as import("../payments/payment-router.service").PaymentRouter,
    );
  });

  // ─── POST /orders ─────────────────────────────────────────────────────────

  describe("createOrder", () => {
    it("forces customerId from the JWT subject for customer-role callers", async () => {
      ordersService.createOrder.mockResolvedValue({
        order: makeOrderDoc(),
      });
      const dto = makeCreateDto({ guestEmail: undefined });

      await controller.createOrder(dto, makeCtx());

      expect(dto.customerId).toBe("customer-user-id");
      expect(ordersService.createOrder).toHaveBeenCalledWith(dto);
    });

    it("keeps the dto customerId for staff callers creating an order on behalf of a customer", async () => {
      ordersService.createOrder.mockResolvedValue({
        order: makeOrderDoc(),
      });
      const dto = makeCreateDto({
        customerId: "507f1f77bcf86cd799439099",
        guestEmail: undefined,
      });

      await controller.createOrder(
        dto,
        makeCtx({ userId: "staff-user-id", roles: ["store_manager"] }),
      );

      expect(dto.customerId).toBe("507f1f77bcf86cd799439099");
    });

    it("throws BadRequest when a guest order has neither customerId nor guestEmail", async () => {
      const dto = makeCreateDto({ guestEmail: undefined });

      await expect(controller.createOrder(dto, null)).rejects.toMatchObject({
        status: 400,
        response: { code: ErrorCode.VALIDATION_ERROR },
      });
      expect(ordersService.createOrder).not.toHaveBeenCalled();
    });

    it("allows anonymous guest order creation (no caller context) with guestEmail", async () => {
      ordersService.createOrder.mockResolvedValue({
        order: makeOrderDoc(),
      });
      const dto = makeCreateDto();

      const body = await controller.createOrder(dto, null);

      expect(ordersService.createOrder).toHaveBeenCalledWith(dto);
      expect(body["orderNumber"]).toBe("LAG-20240115-0001");
    });

    it("exposes the raw guest token and guest JWT exactly once in the create response", async () => {
      ordersService.createOrder.mockResolvedValue({
        order: makeOrderDoc(),
        guestToken: "raw-guest-uuid",
        guestJwt: "signed.guest.jwt",
      });

      const body = await controller.createOrder(makeCreateDto(), null);

      expect(body["guestToken"]).toBe("raw-guest-uuid");
      expect(body["guestJwt"]).toBe("signed.guest.jwt");
    });

    it("never leaks the persisted guestTokenHash in any response body", async () => {
      ordersService.createOrder.mockResolvedValue({
        order: makeOrderDoc(),
        guestToken: "raw-guest-uuid",
      });

      const body = await controller.createOrder(makeCreateDto(), null);

      expect(body["guestTokenHash"]).toBeUndefined();
    });
  });

  // ─── GET /orders/:id ──────────────────────────────────────────────────────

  describe("getOrder", () => {
    const orderId = "507f1f77bcf86cd7994390aa";

    it("returns a Forbidden response when a guest JWT targets a different order", async () => {
      const request: RouteRequest = {
        headers: {},
        guestUser: {
          orderId: "507f1f77bcf86cd7994390bb",
          guestToken: "raw-guest-uuid",
        },
      } as RouteRequest;

      await expect(controller.getOrder(orderId, request)).rejects.toMatchObject(
        {
          status: 403,
          response: { code: ErrorCode.FORBIDDEN },
        },
      );
      expect(ordersService.findOrderForGuest).not.toHaveBeenCalled();
      expect(ordersService.findOrderForCaller).not.toHaveBeenCalled();
    });

    it("routes guest JWTs for the associated order to findOrderForGuest", async () => {
      ordersService.findOrderForGuest.mockResolvedValue(makeOrderDoc());
      const request: RouteRequest = {
        headers: {},
        guestUser: { orderId, guestToken: "raw-guest-uuid" },
      } as RouteRequest;

      const body = await controller.getOrder(orderId, request);

      expect(ordersService.findOrderForGuest).toHaveBeenCalledWith(
        orderId,
        "raw-guest-uuid",
      );
      expect(ordersService.findOrderForCaller).not.toHaveBeenCalled();
      expect(body["guestTokenHash"]).toBeUndefined();
    });

    it("routes authenticated callers to findOrderForCaller with their scope context", async () => {
      ordersService.findOrderForCaller.mockResolvedValue(makeOrderDoc());
      const ctx = makeCtx();
      const request: RouteRequest = {
        headers: {},
        scopeContext: ctx,
      } as RouteRequest;

      await controller.getOrder(orderId, request);

      expect(ordersService.findOrderForCaller).toHaveBeenCalledWith(
        orderId,
        ctx,
      );
      expect(ordersService.findOrderForGuest).not.toHaveBeenCalled();
    });
  });

  // ─── PATCH /orders/:id/cancel ─────────────────────────────────────────────

  describe("cancelOrder", () => {
    const orderId = "507f1f77bcf86cd7994390cc";

    it("delegates to cancelOrderForCaller with the caller scope context", async () => {
      ordersService.cancelOrderForCaller.mockResolvedValue(makeOrderDoc());
      const ctx = makeCtx();

      const body = await controller.cancelOrder(orderId, ctx);

      expect(ordersService.cancelOrderForCaller).toHaveBeenCalledWith(
        orderId,
        ctx,
      );
      expect(body["status"]).toBe("pending_payment");
      expect(body["guestTokenHash"]).toBeUndefined();
    });
  });
});

// Keep BadRequestException/ForbiddenException imports referenced for tree of
// assertions above (guards against accidental unused-import pruning edits).
void BadRequestException;
void ForbiddenException;
