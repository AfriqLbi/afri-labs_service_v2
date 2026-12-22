// @nestjs/jwt must be mocked before any import that transitively pulls it in,
// because its ESM-only dist fails under ts-jest's CJS transform.
jest.mock("@nestjs/jwt", () => ({
  JwtService: class MockJwtService {
    async signAsync(_payload: unknown, _opts?: unknown): Promise<string> {
      return "signed.jwt.token";
    }
    decode(_token: string): unknown {
      return {};
    }
  },
}));

import { Test, TestingModule } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { getQueueToken } from "@nestjs/bullmq";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import {
  NotFoundException,
  UnprocessableEntityException,
  ForbiddenException,
} from "@nestjs/common";
import { Types } from "mongoose";

import { OrdersService } from "./orders.service";
import { Order } from "./schemas/order.schema";
import { Country } from "../organisation/schemas/country.schema";
import { Store } from "../organisation/schemas/store.schema";
import { Variant } from "../catalogue/schemas/variant.schema";
import { StoreProduct } from "../catalogue/schemas/store-product.schema";
import { User } from "../auth/schemas/user.schema";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { OrderNumberService } from "./order-number.service";
import { OrderRoutingService } from "./order-routing.service";
import { PriceResolutionService } from "../pricing/price-resolution.service";
import { ReservationService } from "../inventory/reservation.service";
import { AuditService } from "../../core/audit/audit.service";
import { ErrorCode } from "../../shared/types/error-codes";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CreateOrderDto } from "./dto/create-order.dto";

// ─── Helper factories ────────────────────────────────────────────────────────

function oid() {
  return new Types.ObjectId().toHexString();
}

const storeId = oid();
const countryId = oid();
const customerId = oid();
const variantId = oid();
const storeProductId = oid();

function baseDto(overrides: Partial<CreateOrderDto> = {}): CreateOrderDto {
  return {
    storeId,
    countryId,
    customerId,
    lines: [
      {
        variantId,
        storeProductId,
        qty: 2,
        unitPrice: 1000,
        currency: "NGN",
      },
    ],
    deliveryFee: 500,
    deliveryMethod: "standard",
    ...overrides,
  } as CreateOrderDto;
}

function makeCountry(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(countryId),
    status: "active",
    guestCheckoutEnabled: true,
    currency: "NGN",
    ...overrides,
  };
}

function makeStore(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(storeId),
    code: "LAG",
    fulfillsFromPhysical: false,
    status: "active",
    ...overrides,
  };
}

function makeVariant(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(variantId),
    sku: "SKU-001",
    attributes: new Map([["size", "L"]]),
    storeProductId: new Types.ObjectId(storeProductId),
    ...overrides,
  };
}

function makeStoreProduct(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(storeProductId),
    name: "Test Product",
    ...overrides,
  };
}

function makeUser(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(customerId),
    email: "customer@test.com",
    status: "active",
    ...overrides,
  };
}

function makeResolvedPrice(price = 5000, currency = "NGN") {
  return { price, currency, resolvedAt: new Date() };
}

function makeOrderDoc(orderId = oid()) {
  return {
    _id: new Types.ObjectId(orderId),
    status: "pending_payment",
    version: 0,
  };
}

// ─── Mock model helpers ──────────────────────────────────────────────────────

function mockFindById(result: unknown) {
  return { exec: jest.fn().mockResolvedValue(result) };
}

function makeModel(findByIdResult: unknown, createResult: unknown = null) {
  return {
    findById: jest.fn().mockReturnValue(mockFindById(findByIdResult)),
    create: jest.fn().mockResolvedValue(createResult),
  };
}

function makeNotificationsQueue() {
  return {
    add: jest.fn().mockResolvedValue({ id: "order_placed-job" }),
  };
}

// ─── Test suite ──────────────────────────────────────────────────────────────

describe("OrdersService.createOrder()", () => {
  let service: OrdersService;

  let orderModel: ReturnType<typeof makeModel>;
  let countryModel: ReturnType<typeof makeModel>;
  let storeModel: ReturnType<typeof makeModel>;
  let variantModel: ReturnType<typeof makeModel>;
  let storeProductModel: ReturnType<typeof makeModel>;
  let userModel: ReturnType<typeof makeModel>;
  let notificationsQueue: ReturnType<typeof makeNotificationsQueue>;

  let orderNumberService: { generateOrderNumber: jest.Mock };
  let orderRoutingService: { route: jest.Mock };
  let priceResolutionService: { resolveWithCountry: jest.Mock };
  let reservationService: { reserve: jest.Mock };
  let auditService: { enqueue: jest.Mock };
  let jwtService: { signAsync: jest.Mock };
  let configService: { get: jest.Mock };

  beforeEach(async () => {
    const orderDocId = oid();
    orderModel = makeModel(null, makeOrderDoc(orderDocId));
    countryModel = makeModel(makeCountry());
    storeModel = makeModel(makeStore());
    variantModel = makeModel(makeVariant());
    storeProductModel = makeModel(makeStoreProduct());
    userModel = makeModel(makeUser());
    notificationsQueue = makeNotificationsQueue();

    orderNumberService = {
      generateOrderNumber: jest.fn().mockResolvedValue("LAG-20240101-0001"),
    };
    orderRoutingService = {
      route: jest.fn().mockResolvedValue({ fulfillingStoreId: storeId }),
    };
    priceResolutionService = {
      resolveWithCountry: jest.fn().mockResolvedValue(makeResolvedPrice()),
    };
    reservationService = { reserve: jest.fn().mockResolvedValue([]) };
    auditService = { enqueue: jest.fn() };
    jwtService = { signAsync: jest.fn().mockResolvedValue("signed.jwt.token") };
    configService = { get: jest.fn().mockReturnValue("test-secret") };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrdersService,
        {
          provide: getModelToken("AccountingPeriod"),
          useValue: { findOne: async () => null },
        },
        { provide: getModelToken(Order.name), useValue: orderModel },
        { provide: getModelToken(Country.name), useValue: countryModel },
        { provide: getModelToken(Store.name), useValue: storeModel },
        { provide: getModelToken(Variant.name), useValue: variantModel },
        {
          provide: getModelToken(StoreProduct.name),
          useValue: storeProductModel,
        },
        { provide: getModelToken(User.name), useValue: userModel },
        {
          provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
          useValue: notificationsQueue,
        },
        { provide: OrderNumberService, useValue: orderNumberService },
        { provide: OrderRoutingService, useValue: orderRoutingService },
        { provide: PriceResolutionService, useValue: priceResolutionService },
        { provide: ReservationService, useValue: reservationService },
        { provide: AuditService, useValue: auditService },
        { provide: JwtService, useValue: jwtService },
        { provide: ConfigService, useValue: configService },
      ],
    }).compile();

    service = module.get<OrdersService>(OrdersService);
  });

  // ── 1. Country validation ──────────────────────────────────────────────────

  it("throws NotFoundException when country does not exist", async () => {
    countryModel.findById.mockReturnValue(mockFindById(null));

    await expect(service.createOrder(baseDto())).rejects.toThrow(
      NotFoundException,
    );
  });

  it("throws COUNTRY_PAUSED when country.status is 'paused'", async () => {
    countryModel.findById.mockReturnValue(
      mockFindById(makeCountry({ status: "paused" })),
    );

    await expect(service.createOrder(baseDto())).rejects.toMatchObject({
      response: { code: ErrorCode.COUNTRY_PAUSED },
    });
  });

  it("does not throw when country is 'archived' (non-paused path propagates through store check)", async () => {
    // archived is not specifically rejected by order creation; only 'paused' is
    countryModel.findById.mockReturnValue(
      mockFindById(makeCountry({ status: "archived" })),
    );
    storeModel.findById.mockReturnValue(mockFindById(null));

    await expect(service.createOrder(baseDto())).rejects.toThrow(
      NotFoundException, // store not found, not COUNTRY_PAUSED
    );
  });

  // ── 2. Guest checkout gate ─────────────────────────────────────────────────

  it("throws GUEST_CHECKOUT_DISABLED when guest order and guestCheckoutEnabled=false", async () => {
    countryModel.findById.mockReturnValue(
      mockFindById(makeCountry({ guestCheckoutEnabled: false })),
    );
    const dto = baseDto({
      customerId: undefined,
      guestEmail: "guest@test.com",
    });

    await expect(service.createOrder(dto)).rejects.toMatchObject({
      response: { code: ErrorCode.GUEST_CHECKOUT_DISABLED },
    });
  });

  it("allows guest checkout when guestCheckoutEnabled=true", async () => {
    countryModel.findById.mockReturnValue(
      mockFindById(makeCountry({ guestCheckoutEnabled: true })),
    );
    const dto = baseDto({
      customerId: undefined,
      guestEmail: "guest@test.com",
    });

    const result = await service.createOrder(dto);

    expect(result.order).toBeDefined();
    expect(result.guestToken).toBeDefined();
    expect(typeof result.guestToken).toBe("string");
  });

  // ── 3. Guest token: hash stored, raw token returned separately ────────────

  it("stores bcrypt hash on order (not raw token) and returns raw token separately", async () => {
    countryModel.findById.mockReturnValue(
      mockFindById(makeCountry({ guestCheckoutEnabled: true })),
    );
    const dto = baseDto({
      customerId: undefined,
      guestEmail: "guest@test.com",
    });

    const result = await service.createOrder(dto);

    // The create call's first argument is the Order payload
    const createArg = orderModel.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;

    // guestTokenHash must be a bcrypt hash string — NOT the raw UUID
    expect(typeof createArg.guestTokenHash).toBe("string");
    expect(createArg.guestTokenHash).not.toBe(result.guestToken);
    expect((createArg.guestTokenHash as string).startsWith("$2b$")).toBe(true);

    // Raw token returned separately
    expect(result.guestToken).toBeDefined();
    expect(result.guestJwt).toBe("signed.jwt.token");
  });

  it("sets guestTokenHash to null for authenticated orders", async () => {
    const result = await service.createOrder(baseDto());

    const createArg = orderModel.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(createArg.guestTokenHash).toBeNull();
    expect(result.guestToken).toBeUndefined();
    expect(result.guestJwt).toBeUndefined();
  });

  // ── 4. Price snapshot + totals ─────────────────────────────────────────────

  it("calls priceResolutionService.resolveWithCountry once per line", async () => {
    await service.createOrder(baseDto());

    expect(priceResolutionService.resolveWithCountry).toHaveBeenCalledTimes(1);
    expect(priceResolutionService.resolveWithCountry).toHaveBeenCalledWith(
      storeId,
      variantId,
      countryId,
      expect.any(Date),
    );
  });

  it("computes subtotal as sum of lineTotals and total = subtotal + deliveryFee", async () => {
    // resolvedPrice.price = 5000, qty = 2 → lineTotal = 10000
    // deliveryFee = 500 → total = 10500
    priceResolutionService.resolveWithCountry.mockResolvedValue(
      makeResolvedPrice(5000),
    );

    await service.createOrder(baseDto({ deliveryFee: 500 }));

    const createArg = orderModel.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(createArg.subtotal).toBe(10000);
    expect(createArg.total).toBe(10500);
    expect(createArg.deliveryFee).toBe(500);
  });

  it("computes correct totals with multiple lines", async () => {
    const variantId2 = oid();
    const storeProductId2 = oid();

    // Return different prices for each call
    priceResolutionService.resolveWithCountry
      .mockResolvedValueOnce(makeResolvedPrice(3000)) // line 1: 3000 * 2 = 6000
      .mockResolvedValueOnce(makeResolvedPrice(2000)); // line 2: 2000 * 3 = 6000

    variantModel.findById
      .mockReturnValueOnce(mockFindById(makeVariant()))
      .mockReturnValueOnce(
        mockFindById({
          _id: new Types.ObjectId(variantId2),
          sku: "SKU-002",
          attributes: new Map(),
          storeProductId: new Types.ObjectId(storeProductId2),
        }),
      );
    storeProductModel.findById
      .mockReturnValueOnce(mockFindById(makeStoreProduct()))
      .mockReturnValueOnce(
        mockFindById({
          _id: new Types.ObjectId(storeProductId2),
          name: "Product 2",
        }),
      );

    const dto = baseDto({
      lines: [
        { variantId, storeProductId, qty: 2, unitPrice: 3000, currency: "NGN" },
        {
          variantId: variantId2,
          storeProductId: storeProductId2,
          qty: 3,
          unitPrice: 2000,
          currency: "NGN",
        },
      ],
      deliveryFee: 1000,
    });

    await service.createOrder(dto);

    const createArg = orderModel.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(createArg.subtotal).toBe(12000); // 6000 + 6000
    expect(createArg.total).toBe(13000); // 12000 + 1000
  });

  it("defaults deliveryFee to 0 when omitted", async () => {
    priceResolutionService.resolveWithCountry.mockResolvedValue(
      makeResolvedPrice(1000),
    );

    await service.createOrder(baseDto({ deliveryFee: undefined }));

    const createArg = orderModel.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(createArg.deliveryFee).toBe(0);
    expect(createArg.total).toBe(2000); // 1000 * 2 + 0
  });

  // ── 5. Routing ─────────────────────────────────────────────────────────────

  it("calls OrderRoutingService.route when fulfillsFromPhysical=true", async () => {
    const physicalStoreId = oid();
    storeModel.findById.mockReturnValue(
      mockFindById(makeStore({ fulfillsFromPhysical: true })),
    );
    orderRoutingService.route.mockResolvedValue({
      fulfillingStoreId: physicalStoreId,
    });

    await service.createOrder(baseDto());

    expect(orderRoutingService.route).toHaveBeenCalledWith(
      storeId,
      countryId,
      [{ variantId, qty: 2 }],
      // deliveryAddress is undefined in baseDto() — route receives it as-is
      undefined,
    );

    // fulfillingStoreId on the Order doc should be the routed store
    const createArg = orderModel.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(String(createArg.fulfillingStoreId as Types.ObjectId)).toBe(
      physicalStoreId,
    );
  });

  it("does NOT call OrderRoutingService.route when fulfillsFromPhysical=false", async () => {
    storeModel.findById.mockReturnValue(
      mockFindById(makeStore({ fulfillsFromPhysical: false })),
    );

    await service.createOrder(baseDto());

    expect(orderRoutingService.route).not.toHaveBeenCalled();

    // fulfillingStoreId should equal the selling storeId
    const createArg = orderModel.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(String(createArg.fulfillingStoreId as Types.ObjectId)).toBe(storeId);
  });

  // ── 6. ReservationService.reserve ─────────────────────────────────────────

  it("calls ReservationService.reserve with correct (fulfillingStoreId, variantId, qty) triples", async () => {
    await service.createOrder(baseDto());

    expect(reservationService.reserve).toHaveBeenCalledWith(
      expect.any(String), // orderId
      [
        {
          storeId, // selling store (fulfillsFromPhysical=false → same as selling store)
          variantId,
          qty: 2,
        },
      ],
    );
  });

  it("uses routed fulfillingStoreId (not selling storeId) in reservation lines when routed", async () => {
    const physicalStoreId = oid();
    storeModel.findById.mockReturnValue(
      mockFindById(makeStore({ fulfillsFromPhysical: true })),
    );
    orderRoutingService.route.mockResolvedValue({
      fulfillingStoreId: physicalStoreId,
    });

    await service.createOrder(baseDto());

    expect(reservationService.reserve).toHaveBeenCalledWith(
      expect.any(String),
      [{ storeId: physicalStoreId, variantId, qty: 2 }],
    );
  });

  // ── 7. OrderNumberService.generateOrderNumber ──────────────────────────────

  it("calls generateOrderNumber with correct (storeId, storeCode)", async () => {
    storeModel.findById.mockReturnValue(
      mockFindById(makeStore({ code: "ABJ" })),
    );

    await service.createOrder(baseDto());

    expect(orderNumberService.generateOrderNumber).toHaveBeenCalledWith(
      storeId,
      "ABJ",
    );
  });

  it("sets orderNumber on the created Order from OrderNumberService result", async () => {
    orderNumberService.generateOrderNumber.mockResolvedValue(
      "ABJ-20240115-0007",
    );

    await service.createOrder(baseDto());

    const createArg = orderModel.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(createArg.orderNumber).toBe("ABJ-20240115-0007");
  });

  // ── 8. AuditService.enqueue ────────────────────────────────────────────────

  it("calls AuditService.enqueue with action 'order_status_changed'", async () => {
    await service.createOrder(baseDto());

    expect(auditService.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        entity: "Order",
        action: "order_status_changed",
        after: { status: "pending_payment" },
      }),
    );
  });

  it("sets actorId to customerId for authenticated orders", async () => {
    await service.createOrder(baseDto({ customerId }));

    expect(auditService.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: customerId }),
    );
  });

  it("sets actorId to 'guest' for guest orders", async () => {
    countryModel.findById.mockReturnValue(
      mockFindById(makeCountry({ guestCheckoutEnabled: true })),
    );
    const dto = baseDto({ customerId: undefined, guestEmail: "g@test.com" });

    await service.createOrder(dto);

    expect(auditService.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: "guest" }),
    );
  });

  // ── 9. Order status and version ────────────────────────────────────────────

  it("creates Order with status=pending_payment and version=0", async () => {
    await service.createOrder(baseDto());

    const createArg = orderModel.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(createArg.status).toBe("pending_payment");
    expect(createArg.version).toBe(0);
  });

  // ── 10. Store not found ────────────────────────────────────────────────────

  it("throws NotFoundException when store does not exist", async () => {
    storeModel.findById.mockReturnValue(mockFindById(null));

    await expect(service.createOrder(baseDto())).rejects.toThrow(
      NotFoundException,
    );
  });

  // ── 11. Variant not found ──────────────────────────────────────────────────

  it("throws NotFoundException when variant does not exist", async () => {
    variantModel.findById.mockReturnValue(mockFindById(null));

    await expect(service.createOrder(baseDto())).rejects.toThrow(
      NotFoundException,
    );
  });

  // ── 12. StoreProduct not found ─────────────────────────────────────────────

  it("throws NotFoundException when storeProduct does not exist", async () => {
    storeProductModel.findById.mockReturnValue(mockFindById(null));

    await expect(service.createOrder(baseDto())).rejects.toThrow(
      NotFoundException,
    );
  });

  // ── 13. ITEM_NOT_SELLABLE propagation ──────────────────────────────────────

  it("propagates UnprocessableEntityException from priceResolutionService", async () => {
    priceResolutionService.resolveWithCountry.mockRejectedValue(
      new UnprocessableEntityException({ code: ErrorCode.ITEM_NOT_SELLABLE }),
    );

    await expect(service.createOrder(baseDto())).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  // ── 14. Guest JWT signing ──────────────────────────────────────────────────

  it("signs guest JWT with correct claims including orderId and guestToken", async () => {
    countryModel.findById.mockReturnValue(
      mockFindById(makeCountry({ guestCheckoutEnabled: true })),
    );
    const dto = baseDto({ customerId: undefined, guestEmail: "g@test.com" });

    await service.createOrder(dto);

    // signAsync should be called with { sub: orderId, guestToken: rawUUID, type: 'guest' }
    expect(jwtService.signAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "guest",
        sub: expect.any(String),
        guestToken: expect.any(String),
      }),
      expect.objectContaining({ expiresIn: "7d" }),
    );
  });

  it("does NOT call jwtService.signAsync for authenticated orders", async () => {
    await service.createOrder(baseDto({ customerId }));

    expect(jwtService.signAsync).not.toHaveBeenCalled();
  });

  // ── 15. order_placed notification enqueue (Task 21.5 / Requirement 35.1) ─

  it("enqueues exactly one 'order_placed' notification job with the customer's email for authenticated orders", async () => {
    orderNumberService.generateOrderNumber.mockResolvedValue(
      "LAG-20250101-0009",
    );

    await service.createOrder(baseDto());

    expect(notificationsQueue.add).toHaveBeenCalledTimes(1);

    const [jobName, payload, opts] = notificationsQueue.add.mock.calls[0] as [
      string,
      Record<string, any>,
      Record<string, any>,
    ];
    expect(jobName).toBe("order_placed");
    expect(payload.templateType).toBe("order_placed");
    expect(payload.recipientEmail).toBe("customer@test.com");
    expect(payload.data).toMatchObject({
      orderNumber: "LAG-20250101-0009",
      total: 10500, // 5000 * 2 + 500 delivery fee
      currency: "NGN",
      storeId,
      countryId,
      guest: false,
    });
    expect(typeof payload.data.orderId).toBe("string");
    expect(opts).toMatchObject({
      jobId: `order_placed:${payload.data.orderId}`,
      removeOnComplete: true,
    });
  });

  it("enqueues the 'order_placed' job with guestEmail and guest=true for guest orders", async () => {
    countryModel.findById.mockReturnValue(
      mockFindById(makeCountry({ guestCheckoutEnabled: true })),
    );
    const dto = baseDto({
      customerId: undefined,
      guestEmail: "guest@test.com",
    });

    await service.createOrder(dto);

    expect(notificationsQueue.add).toHaveBeenCalledTimes(1);
    const [jobName, payload] = notificationsQueue.add.mock.calls[0] as [
      string,
      Record<string, any>,
    ];
    expect(jobName).toBe("order_placed");
    expect(payload.recipientEmail).toBe("guest@test.com");
    expect(payload.data).toMatchObject({ guest: true });
  });

  it("does NOT enqueue an 'order_placed' job when no contact email is available", async () => {
    // Guest DTO without a guestEmail — nothing to send to.
    countryModel.findById.mockReturnValue(
      mockFindById(makeCountry({ guestCheckoutEnabled: true })),
    );
    const dto = baseDto({
      customerId: undefined,
      guestEmail: undefined,
    });

    await service.createOrder(dto);

    expect(notificationsQueue.add).not.toHaveBeenCalled();
  });

  it("does not fail order creation when the notifications queue rejects", async () => {
    notificationsQueue.add.mockRejectedValue(new Error("Redis down"));

    const result = await service.createOrder(baseDto());

    expect(result.order).toBeDefined();
    expect(orderModel.create).toHaveBeenCalledTimes(1);
    expect(reservationService.reserve).toHaveBeenCalledTimes(1);
  });

  it("throws NotFoundException before any writes when the customer user does not exist", async () => {
    userModel.findById.mockReturnValue(mockFindById(null));

    await expect(service.createOrder(baseDto())).rejects.toThrow(
      NotFoundException,
    );

    expect(orderModel.create).not.toHaveBeenCalled();
    expect(reservationService.reserve).not.toHaveBeenCalled();
    expect(notificationsQueue.add).not.toHaveBeenCalled();
  });

  it("still returns guestToken and guestJwt for guest orders (Requirement 13.2 regression)", async () => {
    countryModel.findById.mockReturnValue(
      mockFindById(makeCountry({ guestCheckoutEnabled: true })),
    );
    const dto = baseDto({
      customerId: undefined,
      guestEmail: "guest@test.com",
    });

    const result = await service.createOrder(dto);

    expect(typeof result.guestToken).toBe("string");
    expect(result.guestJwt).toBe("signed.jwt.token");
  });
});

// ─── OrdersService.cancelOrder() ────────────────────────────────────────────

describe("OrdersService.cancelOrder()", () => {
  let service: OrdersService;

  let orderModel: {
    findById: jest.Mock;
    create: jest.Mock;
    findOneAndUpdate: jest.Mock;
  };
  let countryModel: ReturnType<typeof makeModel>;
  let storeModel: ReturnType<typeof makeModel>;
  let variantModel: ReturnType<typeof makeModel>;
  let storeProductModel: ReturnType<typeof makeModel>;

  let reservationService: { reserve: jest.Mock; releaseAllForOrder: jest.Mock };
  let auditService: { enqueue: jest.Mock };
  let jwtService: { signAsync: jest.Mock };
  let configService: { get: jest.Mock };
  let orderNumberService: { generateOrderNumber: jest.Mock };
  let orderRoutingService: { route: jest.Mock };
  let priceResolutionService: { resolveWithCountry: jest.Mock };
  let userModel: ReturnType<typeof makeModel>;
  let notificationsQueue: ReturnType<typeof makeNotificationsQueue>;

  const orderId = oid();
  const mockCtx: ScopeContext = {
    userId: oid(),
    companyId: oid(),
    countryIds: [countryId],
    storeIds: [storeId],
    roles: ["store_manager"],
  };

  function makeCancelOrderDoc(overrides: Record<string, unknown> = {}) {
    return {
      _id: new Types.ObjectId(orderId),
      status: "pending_payment",
      version: 3,
      storeId: new Types.ObjectId(storeId),
      countryId: new Types.ObjectId(countryId),
      ...overrides,
    };
  }

  beforeEach(async () => {
    orderModel = {
      findById: jest.fn().mockReturnValue(mockFindById(makeCancelOrderDoc())),
      create: jest.fn(),
      findOneAndUpdate: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          ...makeCancelOrderDoc(),
          status: "cancelled",
          version: 4,
        }),
      }),
    };
    countryModel = makeModel(makeCountry());
    storeModel = makeModel(makeStore());
    variantModel = makeModel(makeVariant());
    storeProductModel = makeModel(makeStoreProduct());
    userModel = makeModel(makeUser());
    notificationsQueue = makeNotificationsQueue();

    orderNumberService = {
      generateOrderNumber: jest.fn().mockResolvedValue("LAG-20240101-0001"),
    };
    orderRoutingService = {
      route: jest.fn().mockResolvedValue({ fulfillingStoreId: storeId }),
    };
    priceResolutionService = {
      resolveWithCountry: jest.fn().mockResolvedValue(makeResolvedPrice()),
    };
    reservationService = {
      reserve: jest.fn().mockResolvedValue([]),
      releaseAllForOrder: jest.fn().mockResolvedValue(undefined),
    };
    auditService = { enqueue: jest.fn() };
    jwtService = { signAsync: jest.fn().mockResolvedValue("signed.jwt.token") };
    configService = { get: jest.fn().mockReturnValue("test-secret") };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrdersService,
        {
          provide: getModelToken("AccountingPeriod"),
          useValue: { findOne: async () => null },
        },
        { provide: getModelToken(Order.name), useValue: orderModel },
        { provide: getModelToken(Country.name), useValue: countryModel },
        { provide: getModelToken(Store.name), useValue: storeModel },
        { provide: getModelToken(Variant.name), useValue: variantModel },
        {
          provide: getModelToken(StoreProduct.name),
          useValue: storeProductModel,
        },
        { provide: getModelToken(User.name), useValue: userModel },
        {
          provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
          useValue: notificationsQueue,
        },
        { provide: OrderNumberService, useValue: orderNumberService },
        { provide: OrderRoutingService, useValue: orderRoutingService },
        { provide: PriceResolutionService, useValue: priceResolutionService },
        { provide: ReservationService, useValue: reservationService },
        { provide: AuditService, useValue: auditService },
        { provide: JwtService, useValue: jwtService },
        { provide: ConfigService, useValue: configService },
      ],
    }).compile();

    service = module.get<OrdersService>(OrdersService);
  });

  // ── 1. Status guard: non-pending_payment → 422 ────────────────────────────

  it("throws CANCELLATION_NOT_ALLOWED when order status is 'paid'", async () => {
    orderModel.findById.mockReturnValue(
      mockFindById(makeCancelOrderDoc({ status: "paid" })),
    );

    await expect(service.cancelOrder(orderId, mockCtx)).rejects.toMatchObject({
      response: { code: "CANCELLATION_NOT_ALLOWED" },
    });

    expect(orderModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(reservationService.releaseAllForOrder).not.toHaveBeenCalled();
    expect(auditService.enqueue).not.toHaveBeenCalled();
  });

  it("throws CANCELLATION_NOT_ALLOWED when order status is 'confirmed'", async () => {
    orderModel.findById.mockReturnValue(
      mockFindById(makeCancelOrderDoc({ status: "confirmed" })),
    );

    await expect(service.cancelOrder(orderId, mockCtx)).rejects.toMatchObject({
      response: { code: "CANCELLATION_NOT_ALLOWED" },
    });
  });

  it("throws CANCELLATION_NOT_ALLOWED when order status is 'shipped'", async () => {
    orderModel.findById.mockReturnValue(
      mockFindById(makeCancelOrderDoc({ status: "shipped" })),
    );

    await expect(service.cancelOrder(orderId, mockCtx)).rejects.toMatchObject({
      response: { code: "CANCELLATION_NOT_ALLOWED" },
    });
  });

  it("throws CANCELLATION_NOT_ALLOWED when order is already 'cancelled'", async () => {
    orderModel.findById.mockReturnValue(
      mockFindById(makeCancelOrderDoc({ status: "cancelled" })),
    );

    await expect(service.cancelOrder(orderId, mockCtx)).rejects.toMatchObject({
      response: { code: "CANCELLATION_NOT_ALLOWED" },
    });
  });

  // ── 2. Happy path: pending_payment → cancelled ────────────────────────────

  it("transitions status to 'cancelled' and returns the updated order", async () => {
    const updatedDoc = {
      ...makeCancelOrderDoc(),
      status: "cancelled",
      version: 4,
    };
    orderModel.findOneAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue(updatedDoc),
    });

    const result = await service.cancelOrder(orderId, mockCtx);

    expect(result.status).toBe("cancelled");
  });

  it("calls findOneAndUpdate with the order's _id and expected version (optimistic lock)", async () => {
    const orderDoc = makeCancelOrderDoc({ version: 7 });
    orderModel.findById.mockReturnValue(mockFindById(orderDoc));
    const updatedDoc = { ...orderDoc, status: "cancelled", version: 8 };
    orderModel.findOneAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue(updatedDoc),
    });

    await service.cancelOrder(orderId, mockCtx);

    expect(orderModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: orderDoc._id, version: 7 },
      { $set: { status: "cancelled" }, $inc: { version: 1 } },
      { new: true },
    );
  });

  it("calls releaseAllForOrder with the orderId after successful status update", async () => {
    await service.cancelOrder(orderId, mockCtx);

    expect(reservationService.releaseAllForOrder).toHaveBeenCalledWith(orderId);
  });

  it("enqueues an audit job with correct before/after and actorId from ctx", async () => {
    const orderDoc = makeCancelOrderDoc();
    orderModel.findById.mockReturnValue(mockFindById(orderDoc));

    await service.cancelOrder(orderId, mockCtx);

    expect(auditService.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        entity: "Order",
        entityId: orderId,
        action: "order_status_changed",
        actorId: mockCtx.userId,
        before: { status: "pending_payment" },
        after: { status: "cancelled" },
      }),
    );
  });

  it("includes storeId and countryId in the audit payload", async () => {
    await service.cancelOrder(orderId, mockCtx);

    expect(auditService.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        storeId: storeId,
        countryId: countryId,
      }),
    );
  });

  // ── 3. Optimistic lock conflict → 409 ORDER_VERSION_CONFLICT ─────────────

  it("throws ORDER_VERSION_CONFLICT when findOneAndUpdate returns null", async () => {
    orderModel.findOneAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue(null),
    });

    await expect(service.cancelOrder(orderId, mockCtx)).rejects.toMatchObject({
      response: { code: "ORDER_VERSION_CONFLICT" },
    });

    // Reservations and audit must NOT be touched when the update fails
    expect(reservationService.releaseAllForOrder).not.toHaveBeenCalled();
    expect(auditService.enqueue).not.toHaveBeenCalled();
  });

  // ── 4. Order not found ────────────────────────────────────────────────────

  it("throws NotFoundException when order does not exist", async () => {
    orderModel.findById.mockReturnValue(mockFindById(null));

    await expect(service.cancelOrder(orderId, mockCtx)).rejects.toThrow(
      NotFoundException,
    );
  });
});

// ─── Task 21.4 — caller-scoped read / cancel access ──────────────────────────

/**
 * Shared harness for the access-rule suites below. Builds an OrdersService
 * whose Order model mock supports both the plain findById().exec() chain
 * (caller reads / cancels) and the findById().select('+guestTokenHash').exec()
 * chain (guest tracking reads).
 */
function buildAccessHarness(orderDoc: unknown) {
  const orderModel = {
    findById: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(orderDoc),
      select: jest.fn().mockReturnThis(),
    }),
    create: jest.fn(),
    findOneAndUpdate: jest.fn().mockReturnValue({
      exec: jest
        .fn()
        .mockResolvedValue({ ...(orderDoc as object), status: "cancelled" }),
    }),
  };

  const stubModel = makeModel(null);
  const stubUserModel = makeModel(makeUser());
  const stubNotificationsQueue = makeNotificationsQueue();
  const providers = [
    OrdersService,
    { provide: getModelToken(Order.name), useValue: orderModel },
    { provide: getModelToken(Country.name), useValue: stubModel },
    { provide: getModelToken(Store.name), useValue: stubModel },
    { provide: getModelToken(Variant.name), useValue: stubModel },
    { provide: getModelToken(StoreProduct.name), useValue: stubModel },
    { provide: getModelToken(User.name), useValue: stubUserModel },
    {
      provide: getModelToken("AccountingPeriod"),
      useValue: { findOne: async () => null },
    },
    {
      provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
      useValue: stubNotificationsQueue,
    },
    {
      provide: OrderNumberService,
      useValue: { generateOrderNumber: jest.fn() },
    },
    {
      provide: OrderRoutingService,
      useValue: { route: jest.fn() },
    },
    {
      provide: PriceResolutionService,
      useValue: { resolveWithCountry: jest.fn() },
    },
    {
      provide: ReservationService,
      useValue: {
        reserve: jest.fn(),
        releaseAllForOrder: jest.fn().mockResolvedValue(undefined),
      },
    },
    { provide: AuditService, useValue: { enqueue: jest.fn() } },
    { provide: JwtService, useValue: { signAsync: jest.fn() } },
    {
      provide: ConfigService,
      useValue: { get: jest.fn().mockReturnValue("test-secret") },
    },
  ];

  return { orderModel, providers };
}

async function instantiateService(
  providers: unknown[],
): Promise<OrdersService> {
  const module: TestingModule = await Test.createTestingModule({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    providers: providers as any,
  }).compile();
  return module.get<OrdersService>(OrdersService);
}

describe("OrdersService.findOrderForCaller() — access rules (Task 21.4)", () => {
  const orderId = oid();
  const owningCustomerId = oid();
  const orderStoreIdHex = oid();

  function accessOrderDoc(overrides: Record<string, unknown> = {}) {
    return {
      _id: new Types.ObjectId(orderId),
      status: "pending_payment",
      version: 1,
      storeId: new Types.ObjectId(orderStoreIdHex),
      countryId: new Types.ObjectId(countryId),
      customerId: new Types.ObjectId(owningCustomerId),
      ...overrides,
    };
  }

  function customerCtx(userId: string): ScopeContext {
    return {
      userId,
      companyId: oid(),
      countryIds: [],
      storeIds: [],
      roles: ["customer"],
    };
  }

  function staffCtx(storeIds: string[]): ScopeContext;
  function staffCtx(storeIds: string[], roles: string[]): ScopeContext;
  function staffCtx(
    storeIds: string[],
    roles: string[] = ["store_manager"],
  ): ScopeContext {
    return {
      userId: oid(),
      companyId: oid(),
      countryIds: [],
      storeIds,
      roles: roles as ScopeContext["roles"],
    };
  }

  it("returns the order to the owning customer", async () => {
    const { providers } = buildAccessHarness(accessOrderDoc());
    const service = await instantiateService(providers);

    const order = await service.findOrderForCaller(
      orderId,
      customerCtx(owningCustomerId),
    );
    expect(String(order.customerId)).toBe(owningCustomerId);
  });

  it("blocks customer A from reading customer B's order with 403 SCOPE_VIOLATION", async () => {
    const { providers } = buildAccessHarness(accessOrderDoc());
    const service = await instantiateService(providers);

    const otherUserId = oid();
    await expect(
      service.findOrderForCaller(orderId, customerCtx(otherUserId)),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: ErrorCode.SCOPE_VIOLATION },
    });
  });

  it("blocks customers from reading guest orders (no customerId)", async () => {
    const { providers } = buildAccessHarness(
      accessOrderDoc({ customerId: null }),
    );
    const service = await instantiateService(providers);

    await expect(
      service.findOrderForCaller(orderId, customerCtx(oid())),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: ErrorCode.SCOPE_VIOLATION },
    });
  });

  it("blocks staff whose storeIds scope does not include the order's storeId", async () => {
    const { providers } = buildAccessHarness(accessOrderDoc());
    const service = await instantiateService(providers);

    const outOfScopeStore = oid();
    await expect(
      service.findOrderForCaller(orderId, staffCtx([outOfScopeStore])),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: ErrorCode.SCOPE_VIOLATION },
    });
  });

  it("returns the order to staff within the order's storeId scope", async () => {
    const { providers } = buildAccessHarness(accessOrderDoc());
    const service = await instantiateService(providers);

    const order = await service.findOrderForCaller(
      orderId,
      staffCtx([orderStoreIdHex]),
    );
    expect(String(order.storeId)).toBe(orderStoreIdHex);
  });

  it("returns any order to super_admin regardless of storeIds scope", async () => {
    const { providers } = buildAccessHarness(accessOrderDoc());
    const service = await instantiateService(providers);

    const order = await service.findOrderForCaller(
      orderId,
      staffCtx([], ["super_admin"]),
    );
    expect(String(order.storeId)).toBe(orderStoreIdHex);
  });

  it("throws 403 when no caller context is available", async () => {
    const { providers } = buildAccessHarness(accessOrderDoc());
    const service = await instantiateService(providers);

    await expect(
      service.findOrderForCaller(orderId, null),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: ErrorCode.SCOPE_VIOLATION },
    });
  });

  it("throws NotFoundException when the order does not exist", async () => {
    const { providers } = buildAccessHarness(null);
    const service = await instantiateService(providers);

    await expect(
      service.findOrderForCaller(orderId, customerCtx(owningCustomerId)),
    ).rejects.toThrow(NotFoundException);
  });
});

describe("OrdersService.findOrderForGuest() — guest tracking reads (Task 21.4)", () => {
  const orderId = oid();
  const rawGuestToken = "11111111-2222-3333-4444-555555555555";

  it("returns the order when the guest token matches the stored bcrypt hash", async () => {
    const bcrypt = require("bcrypt") as typeof import("bcrypt");
    const doc = {
      _id: new Types.ObjectId(orderId),
      status: "pending_payment",
      guestTokenHash: await bcrypt.hash(rawGuestToken, 4),
    };
    const { providers } = buildAccessHarness(doc);
    const service = await instantiateService(providers);

    const order = await service.findOrderForGuest(orderId, rawGuestToken);
    expect(String(order._id)).toBe(orderId);
  });

  it("throws 403 when the guest token does not match the stored hash", async () => {
    const bcrypt = require("bcrypt") as typeof import("bcrypt");
    const doc = {
      _id: new Types.ObjectId(orderId),
      guestTokenHash: await bcrypt.hash("a-different-uuid", 4),
    };
    const { providers } = buildAccessHarness(doc);
    const service = await instantiateService(providers);

    await expect(
      service.findOrderForGuest(orderId, rawGuestToken),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: ErrorCode.FORBIDDEN },
    });
  });

  it("throws 403 when the order carries no guest token hash", async () => {
    const doc = { _id: new Types.ObjectId(orderId), guestTokenHash: null };
    const { providers } = buildAccessHarness(doc);
    const service = await instantiateService(providers);

    await expect(
      service.findOrderForGuest(orderId, rawGuestToken),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("throws NotFoundException when the order does not exist", async () => {
    const { providers } = buildAccessHarness(null);
    const service = await instantiateService(providers);

    await expect(
      service.findOrderForGuest(orderId, rawGuestToken),
    ).rejects.toThrow(NotFoundException);
  });
});

describe("OrdersService.cancelOrderForCaller() — gated cancellation (Task 21.4)", () => {
  const orderId = oid();
  const owningCustomerId = oid();
  const orderStoreIdHex = oid();

  function cancelDoc(overrides: Record<string, unknown> = {}) {
    return {
      _id: new Types.ObjectId(orderId),
      status: "pending_payment",
      version: 2,
      storeId: new Types.ObjectId(orderStoreIdHex),
      countryId: new Types.ObjectId(countryId),
      customerId: new Types.ObjectId(owningCustomerId),
      ...overrides,
    };
  }

  function customerCtx(userId: string): ScopeContext {
    return {
      userId,
      companyId: oid(),
      countryIds: [],
      storeIds: [],
      roles: ["customer"],
    };
  }

  function staffCtx(storeIds: string[]): ScopeContext {
    return {
      userId: oid(),
      companyId: oid(),
      countryIds: [],
      storeIds,
      roles: ["store_manager"],
    };
  }

  it("cancels the owning customer's pending_payment order", async () => {
    const { orderModel, providers } = buildAccessHarness(cancelDoc());
    const service = await instantiateService(providers);

    const updated = await service.cancelOrderForCaller(
      orderId,
      customerCtx(owningCustomerId),
    );

    expect(updated.status).toBe("cancelled");
    expect(orderModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  it("rejects another customer's cancellation attempt before any writes", async () => {
    const { orderModel, providers } = buildAccessHarness(cancelDoc());
    const service = await instantiateService(providers);

    await expect(
      service.cancelOrderForCaller(orderId, customerCtx(oid())),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: ErrorCode.SCOPE_VIOLATION },
    });

    expect(orderModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("rejects out-of-scope staff cancellation attempts before any writes", async () => {
    const { orderModel, providers } = buildAccessHarness(cancelDoc());
    const service = await instantiateService(providers);

    await expect(
      service.cancelOrderForCaller(orderId, staffCtx([oid()])),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: ErrorCode.SCOPE_VIOLATION },
    });

    expect(orderModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("allows in-scope staff to cancel the order", async () => {
    const { providers } = buildAccessHarness(cancelDoc());
    const service = await instantiateService(providers);

    const updated = await service.cancelOrderForCaller(
      orderId,
      staffCtx([orderStoreIdHex]),
    );
    expect(updated.status).toBe("cancelled");
  });

  it("allows super_admin to cancel any order", async () => {
    const { providers } = buildAccessHarness(cancelDoc());
    const service = await instantiateService(providers);

    const updated = await service.cancelOrderForCaller(orderId, {
      userId: oid(),
      companyId: oid(),
      countryIds: [],
      storeIds: [],
      roles: ["super_admin"],
    });
    expect(updated.status).toBe("cancelled");
  });
});
