/**
 * Unit tests for InventoryService.receiveStock() and InventoryController
 * (Task 17.2 — Requirements 19.2, 19.3, 20.3, 5.5).
 *
 * The Mongoose model/session layer is mocked (same approach as
 * pricing.spec.ts) so no live MongoDB replica set is required.
 */

import { Test, TestingModule } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { MethodNotAllowedException, NotFoundException } from "@nestjs/common";
import { Types } from "mongoose";
import { InventoryService } from "./inventory.service";
import { InventoryController } from "./inventory.controller";
import { StockMovement } from "./schemas/stock-movement.schema";
import { StockLevel } from "./schemas/stock-level.schema";
import { Store } from "../organisation/schemas/store.schema";
import { ReceiveStockDto } from "./dto/receive-stock.dto";
import { AuditService } from "../../core/audit/audit.service";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { computeAverageCost } from "../../shared/utils/money";

// ─── Fixture helpers ──────────────────────────────────────────────────────────

const mockStoreId = new Types.ObjectId().toHexString();
const mockVariantId = new Types.ObjectId().toHexString();
const mockCountryId = new Types.ObjectId();
const mockUserId = new Types.ObjectId().toHexString();
const mockMovementId = new Types.ObjectId();

function makeScopeContext(): ScopeContext {
  return {
    userId: mockUserId,
    companyId: new Types.ObjectId().toHexString(),
    countryIds: [],
    storeIds: [mockStoreId],
    roles: ["store_manager"],
  };
}

function makeDto(overrides: Partial<ReceiveStockDto> = {}): ReceiveStockDto {
  return {
    storeId: mockStoreId,
    variantId: mockVariantId,
    qty: 2,
    unitCost: 333,
    reference: "PO-1234",
    referenceId: "po-1234",
    notes: null,
    ...overrides,
  } as ReceiveStockDto;
}

function makeStoreDoc() {
  return { _id: new Types.ObjectId(mockStoreId), countryId: mockCountryId };
}

function makeMovementDoc() {
  return {
    _id: mockMovementId,
    storeId: new Types.ObjectId(mockStoreId),
    countryId: mockCountryId,
    variantId: new Types.ObjectId(mockVariantId),
    type: "receive",
    qty: 2,
    unitCost: 333,
    reference: "PO-1234",
    referenceId: "po-1234",
    createdAt: new Date(),
  };
}

function makeLevelDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    storeId: new Types.ObjectId(mockStoreId),
    variantId: new Types.ObjectId(mockVariantId),
    countryId: mockCountryId,
    onHand: 5,
    reserved: 0,
    inTransit: 0,
    averageCost: 421,
    ...overrides,
  };
}

/** Query mock for `.session(s).exec()` chains. */
function sessionExecChain(value: unknown) {
  return {
    session: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(value),
    }),
  };
}

function buildMocks(
  overrides: {
    storeDoc?: unknown;
    levelDoc?: unknown;
    movementDocs?: unknown[];
    levelResult?: unknown;
  } = {},
) {
  type SessionMock = {
    withTransaction: jest.Mock;
    endSession: jest.Mock;
  };
  const session: SessionMock = {
    withTransaction: jest.fn(async (fn: (s: SessionMock) => Promise<unknown>) =>
      fn(session),
    ),
    endSession: jest.fn().mockResolvedValue(undefined),
  };

  const storeLookupResult =
    "storeDoc" in overrides ? overrides.storeDoc : makeStoreDoc();
  const levelLookupResult = "levelDoc" in overrides ? overrides.levelDoc : null;

  const stockMovementModel = {
    create: jest
      .fn()
      .mockResolvedValue(overrides.movementDocs ?? [makeMovementDoc()]),
  };

  const stockLevelModel = {
    db: { startSession: jest.fn().mockResolvedValue(session) },
    findOne: jest.fn().mockReturnValue(sessionExecChain(levelLookupResult)),
    findOneAndUpdate: jest
      .fn()
      .mockResolvedValue(overrides.levelResult ?? makeLevelDoc()),
  };

  const storeModel = {
    findById: jest.fn().mockReturnValue(sessionExecChain(storeLookupResult)),
  };

  const auditService = { enqueue: jest.fn() };

  return {
    session,
    stockMovementModel,
    stockLevelModel,
    storeModel,
    auditService,
  };
}

type Mocks = ReturnType<typeof buildMocks>;

async function buildService(mocks: Mocks): Promise<InventoryService> {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      InventoryService,
      {
        provide: getModelToken("AccountingPeriod"),
        useValue: { findOne: async () => null },
      },
      {
        provide: getModelToken(StockMovement.name),
        useValue: mocks.stockMovementModel,
      },
      {
        provide: getModelToken(StockLevel.name),
        useValue: mocks.stockLevelModel,
      },
      { provide: getModelToken(Store.name), useValue: mocks.storeModel },
      { provide: AuditService, useValue: mocks.auditService },
    ],
  }).compile();
  return module.get<InventoryService>(InventoryService);
}

// ─── receiveStock() — movement creation and StockLevel upsert ─────────────────

describe("InventoryService.receiveStock() (Task 17.2)", () => {
  it("creates a StockMovement of type 'receive' with all ledger fields", async () => {
    const mocks = buildMocks();
    const service = await buildService(mocks);

    const result = await service.receiveStock(makeDto(), makeScopeContext());

    expect(result.stockMovement).toBeDefined();
    expect(mocks.stockMovementModel.create).toHaveBeenCalledTimes(1);

    const createArgs = mocks.stockMovementModel.create.mock
      .calls[0] as unknown[];
    const [docs, options] = createArgs as [
      Array<Record<string, unknown>>,
      Record<string, unknown>,
    ];
    expect(Array.isArray(docs)).toBe(true);
    const movement = docs[0] as Record<string, unknown>;
    expect(movement["type"]).toBe("receive");
    expect(movement["qty"]).toBe(2);
    expect(movement["unitCost"]).toBe(333);
    expect(movement["reference"]).toBe("PO-1234");
    expect(movement["referenceId"]).toBe("po-1234");
    expect(String(movement["storeId"])).toBe(mockStoreId);
    expect(String(movement["variantId"])).toBe(mockVariantId);
    expect(String(movement["countryId"])).toBe(String(mockCountryId));
    expect(movement["createdAt"]).toBeInstanceOf(Date);

    // Created inside the transaction session
    expect(options["session"]).toBe(mocks.session);
  });

  it("upserts the StockLevel with $inc { onHand: qty } and upsert: true", async () => {
    const mocks = buildMocks();
    const service = await buildService(mocks);

    await service.receiveStock(makeDto({ qty: 7 }), makeScopeContext());

    expect(mocks.stockLevelModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter, update, opts] = mocks.stockLevelModel.findOneAndUpdate.mock
      .calls[0] as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
    ];

    // Filter targets the unique (storeId, variantId) summary row
    expect(String(filter["storeId"])).toBe(mockStoreId);
    expect(String(filter["variantId"])).toBe(mockVariantId);

    // Atomic increment of onHand only — `available` and `reserved` untouched
    const inc = update["$inc"] as Record<string, unknown>;
    expect(inc).toEqual({ onHand: 7 });
    expect(update["$set"]).toBeDefined();
    expect(inc["available"]).toBeUndefined();
    expect(inc["reserved"]).toBeUndefined();

    expect(opts["upsert"]).toBe(true);
    expect(opts["new"]).toBe(true);
    expect(opts["session"]).toBe(mocks.session);
  });

  it("runs both writes inside a single transaction session", async () => {
    const mocks = buildMocks();
    const service = await buildService(mocks);

    await service.receiveStock(makeDto(), makeScopeContext());

    expect(mocks.stockLevelModel.db.startSession).toHaveBeenCalledTimes(1);
    expect(mocks.session.withTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.session.endSession).toHaveBeenCalledTimes(1);

    // The movement create and the level upsert both used that session
    const createOpts = mocks.stockMovementModel.create.mock
      .calls[0][1] as Record<string, unknown>;
    expect(createOpts["session"]).toBe(mocks.session);
    const upsertOpts = mocks.stockLevelModel.findOneAndUpdate.mock
      .calls[0][2] as Record<string, unknown>;
    expect(upsertOpts["session"]).toBe(mocks.session);
  });

  it("throws NotFoundException and writes nothing when the store does not exist", async () => {
    const mocks = buildMocks({ storeDoc: null });
    const service = await buildService(mocks);

    await expect(
      service.receiveStock(makeDto(), makeScopeContext()),
    ).rejects.toThrow(NotFoundException);

    expect(mocks.stockMovementModel.create).not.toHaveBeenCalled();
    expect(mocks.stockLevelModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.auditService.enqueue).not.toHaveBeenCalled();
    expect(mocks.session.endSession).toHaveBeenCalled();
  });
});

// ─── Requirement 20.3 — average cost recomputation ─────────────────────────────

describe("receiveStock() average-cost recomputation (Requirement 20.3)", () => {
  async function readAppliedAverageCost(mocks: Mocks): Promise<number> {
    const [, update] = mocks.stockLevelModel.findOneAndUpdate.mock
      .calls[0] as unknown as [unknown, Record<string, Record<string, number>>];
    return update["$set"]["averageCost"] as number;
  }

  it("first receipt with zero onHand sets averageCost = unitCost", async () => {
    const mocks = buildMocks({ levelDoc: null });
    const service = await buildService(mocks);

    await service.receiveStock(
      makeDto({ qty: 4, unitCost: 700 }),
      makeScopeContext(),
    );

    // (0 * 0 + 4 * 700) / (0 + 4) = 700
    expect(await readAppliedAverageCost(mocks)).toBe(700);
  });

  it("applies computeAverageCost() with integer Math.round rounding", async () => {
    // (3 * 100 + 2 * 333) / (3 + 2) = 966 / 5 = 193.2 → 193
    const level = makeLevelDoc({ onHand: 3, averageCost: 100 });
    const mocks = buildMocks({ levelDoc: level });
    const service = await buildService(mocks);

    await service.receiveStock(
      makeDto({ qty: 2, unitCost: 333 }),
      makeScopeContext(),
    );

    const expected = computeAverageCost(3, 100, 2, 333);
    expect(expected).toBe(193);
    expect(await readAppliedAverageCost(mocks)).toBe(expected);
  });

  it("rounds .5 up via Math.round ((0*0 + 1 * 5) / (0 + 1) trivial) and mid-values exactly", async () => {
    // (1 * 1 + 1 * 2) / 2 = 1.5 → 2
    const level = makeLevelDoc({ onHand: 1, averageCost: 1 });
    const mocks = buildMocks({ levelDoc: level });
    const service = await buildService(mocks);

    await service.receiveStock(
      makeDto({ qty: 1, unitCost: 2 }),
      makeScopeContext(),
    );

    expect(await readAppliedAverageCost(mocks)).toBe(2);
  });

  it("keeps the previous averageCost when the receipt carries no unitCost", async () => {
    const level = makeLevelDoc({ onHand: 10, averageCost: 421 });
    const mocks = buildMocks({ levelDoc: level });
    const service = await buildService(mocks);

    await service.receiveStock(
      makeDto({ qty: 5, unitCost: undefined }),
      makeScopeContext(),
    );

    expect(await readAppliedAverageCost(mocks)).toBe(421);
  });
});

// ─── Requirement 5.5 — audit enqueue ──────────────────────────────────────────

describe("receiveStock() audit enqueue (Requirement 5.5)", () => {
  it("enqueues a stock_movement_created audit job with entity identifiers", async () => {
    const mocks = buildMocks();
    const service = await buildService(mocks);
    const ctx = makeScopeContext();

    await service.receiveStock(makeDto(), ctx);

    expect(mocks.auditService.enqueue).toHaveBeenCalledTimes(1);
    const payload = mocks.auditService.enqueue.mock.calls[0][0] as Record<
      string,
      unknown
    >;

    expect(payload["entity"]).toBe("StockMovement");
    expect(payload["entityId"]).toBe(String(mockMovementId));
    expect(payload["action"]).toBe("stock_movement_created");
    expect(payload["actorId"]).toBe(ctx.userId);
    expect(payload["storeId"]).toBe(mockStoreId);
    expect(payload["countryId"]).toBe(String(mockCountryId));
  });
});

// ─── Requirement 19.3 / Property 23 — append-only StockMovement ───────────────

describe("StockMovement append-only enforcement (Requirement 19.3 / Property 23)", () => {
  let service: InventoryService;
  let controller: InventoryController;
  let mocks: Mocks;

  beforeEach(async () => {
    mocks = buildMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [InventoryController],
      providers: [
        InventoryService,
        {
          provide: getModelToken("AccountingPeriod"),
          useValue: { findOne: async () => null },
        },
        {
          provide: getModelToken(StockMovement.name),
          useValue: mocks.stockMovementModel,
        },
        {
          provide: getModelToken(StockLevel.name),
          useValue: mocks.stockLevelModel,
        },
        { provide: getModelToken(Store.name), useValue: mocks.storeModel },
        { provide: AuditService, useValue: mocks.auditService },
      ],
    }).compile();

    controller = module.get<InventoryController>(InventoryController);
    service = module.get<InventoryService>(InventoryService);
  });

  it("PATCH on stock-movements/:id throws MethodNotAllowedException (HTTP 405)", () => {
    expect(() => controller.updateStockMovement()).toThrow(
      MethodNotAllowedException,
    );
    expect(() => controller.updateStockMovement()).toThrow(
      expect.objectContaining({ status: 405 }),
    );
  });

  it("DELETE on stock-movements/:id throws MethodNotAllowedException (HTTP 405)", () => {
    expect(() => controller.deleteStockMovement()).toThrow(
      MethodNotAllowedException,
    );
    expect(() => controller.deleteStockMovement()).toThrow(
      expect.objectContaining({ status: 405 }),
    );
  });

  it("InventoryService exposes no update/delete methods for StockMovement", () => {
    const asRecord = service as unknown as Record<string, unknown>;
    expect(asRecord["updateStockMovement"]).toBeUndefined();
    expect(asRecord["deleteStockMovement"]).toBeUndefined();
  });

  it("controller delegates receive to the service with route-param storeId", async () => {
    // Use a super_admin context so the scope check passes for any storeId
    const routeStoreId = new Types.ObjectId().toHexString();
    const dto = makeDto();
    const adminCtx: ScopeContext = {
      ...makeScopeContext(),
      roles: ["super_admin"],
    };

    await controller.receiveStock(routeStoreId, dto, adminCtx);

    expect(dto.storeId).toBe(routeStoreId);
    expect(mocks.stockMovementModel.create).toHaveBeenCalledTimes(1);
  });
});
