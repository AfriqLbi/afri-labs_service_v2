/**
 * Unit tests for OrderRoutingService (Task 21.1).
 *
 * Requirements 27.1 (self-fulfilling virtual stores), 27.2 (candidate
 * predicate + per-line availability coverage), 27.3 (priority then
 * haversine distance ordering) and 27.4 (NO_FULFILLING_STORE diagnostics).
 *
 * The Mongoose Store and StockLevel models are fully mocked (same
 * chainable-query approach as reservation.service.spec.ts) so no live
 * MongoDB instance is required.
 */

import { Test, TestingModule } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Types } from "mongoose";
import {
  OrderRoutingService,
  haversineKm,
  type RouteLine,
} from "./order-routing.service";
import { Store } from "../organisation/schemas/store.schema";
import { StockLevel } from "../inventory/schemas/stock-level.schema";

// ─── Fixture helpers ──────────────────────────────────────────────────────────

const sellingStoreId = new Types.ObjectId().toHexString();
const countryId = new Types.ObjectId().toHexString();
const variantA = new Types.ObjectId().toHexString();
const variantB = new Types.ObjectId().toHexString();

const candidateNear = new Types.ObjectId().toHexString();
const candidateFar = new Types.ObjectId().toHexString();
const candidateCheapPriority = new Types.ObjectId().toHexString();

const DELIVERY = { lat: 6.5, lng: 3.4 };

function makeSellingStore(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(sellingStoreId),
    countryId: new Types.ObjectId(countryId),
    type: "online",
    status: "active",
    settings: {},
    address: {},
    fulfillsFromPhysical: false,
    ...overrides,
  };
}

function makeCandidate(id: string, overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(id),
    countryId: new Types.ObjectId(countryId),
    type: "physical",
    status: "active",
    settings: {},
    address: {},
    ...overrides,
  };
}

interface LevelFixture {
  variantId: string;
  onHand: number;
  reserved: number;
}

interface MockOverrides {
  sellingStore?: unknown;
  candidates?: Array<unknown>;
  levelsByStore?: Record<string, LevelFixture[]>;
}

type Mocks = ReturnType<typeof buildMocks>;

function buildMocks(overrides: MockOverrides = {}) {
  const sellingStore =
    "sellingStore" in overrides
      ? overrides.sellingStore
      : makeSellingStore({ fulfillsFromPhysical: true });
  const candidates = overrides.candidates ?? [];
  const levelsByStore = overrides.levelsByStore ?? {};

  const storeFind = jest.fn().mockImplementation(() => ({
    exec: jest.fn().mockResolvedValue(candidates),
  }));
  const storeFindById = jest.fn().mockImplementation(() => ({
    exec: jest.fn().mockResolvedValue(sellingStore),
  }));
  const storeModel = { find: storeFind, findById: storeFindById };

  const levelFind = jest
    .fn()
    .mockImplementation((filter: Record<string, unknown>) => ({
      exec: jest
        .fn()
        .mockResolvedValue(levelsByStore[String(filter["storeId"])] ?? []),
    }));
  const stockLevelModel = { find: levelFind };

  return { storeModel, stockLevelModel, storeFind, storeFindById, levelFind };
}

async function buildService(mocks: Mocks): Promise<OrderRoutingService> {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      OrderRoutingService,
      { provide: getModelToken(Store.name), useValue: mocks.storeModel },
      {
        provide: getModelToken(StockLevel.name),
        useValue: mocks.stockLevelModel,
      },
    ],
  }).compile();
  return module.get<OrderRoutingService>(OrderRoutingService);
}

const bothLines: RouteLine[] = [
  { variantId: variantA, qty: 3 },
  { variantId: variantB, qty: 2 },
];

function fullCoverageLevels(): Record<string, LevelFixture[]> {
  return {
    [candidateNear]: [
      { variantId: variantA, onHand: 5, reserved: 2 }, // available 3
      { variantId: variantB, onHand: 10, reserved: 1 }, // available 9
    ],
    [candidateFar]: [
      { variantId: variantA, onHand: 4, reserved: 0 }, // available 4
      { variantId: variantB, onHand: 9, reserved: 0 }, // available 9
    ],
    [candidateCheapPriority]: [
      { variantId: variantA, onHand: 100, reserved: 0 },
      { variantId: variantB, onHand: 100, reserved: 0 },
    ],
  };
}

// ─── Requirement 27.1 — virtual stores fulfil themselves ──────────────────────

describe("OrderRoutingService.route() self-fulfilling stores (Requirement 27.1)", () => {
  it("returns the selling store id without any stock or candidate queries", async () => {
    const mocks = buildMocks({
      sellingStore: makeSellingStore({ fulfillsFromPhysical: false }),
    });
    const service = await buildService(mocks);

    await expect(
      service.route(sellingStoreId, countryId, bothLines, DELIVERY),
    ).resolves.toEqual({ fulfillingStoreId: sellingStoreId });

    expect(mocks.storeFind).not.toHaveBeenCalled();
    expect(mocks.levelFind).not.toHaveBeenCalled();
  });

  it("throws NotFoundException when the selling store is unknown", async () => {
    const mocks = buildMocks({ sellingStore: null });
    const service = await buildService(mocks);

    await expect(
      service.route(sellingStoreId, countryId, bothLines),
    ).rejects.toThrow(NotFoundException);
    expect(mocks.storeFind).not.toHaveBeenCalled();
    expect(mocks.levelFind).not.toHaveBeenCalled();
  });

  it("rejects invalid ids and quantities with 400 before any query", async () => {
    const mocks = buildMocks();
    const service = await buildService(mocks);

    await expect(
      service.route("not-an-object-id", countryId, bothLines),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.route(sellingStoreId, countryId, [
        { variantId: "bogus", qty: 1 },
      ]),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.route(sellingStoreId, countryId, [
        { variantId: variantA, qty: 0 },
      ]),
    ).rejects.toThrow(BadRequestException);

    expect(mocks.storeFindById).not.toHaveBeenCalled();
    expect(mocks.storeFind).not.toHaveBeenCalled();
    expect(mocks.levelFind).not.toHaveBeenCalled();
  });
});

// ─── Requirement 27.2 — candidate predicate and per-line coverage ─────────────

describe("OrderRoutingService.route() candidate predicate (Requirement 27.2)", () => {
  it("queries physical active stores in the routing country only", async () => {
    const mocks = buildMocks({
      candidates: [makeCandidate(candidateNear)],
      levelsByStore: fullCoverageLevels(),
    });
    const service = await buildService(mocks);

    await service.route(sellingStoreId, countryId, bothLines);

    expect(mocks.storeFind).toHaveBeenCalledTimes(1);
    const filter = mocks.storeFind.mock.calls[0][0] as Record<string, unknown>;
    expect(String(filter["countryId"])).toBe(countryId);
    expect(filter["type"]).toBe("physical");
    expect(filter["status"]).toBe("active");
  });

  it("falls back to the selling store's countryId when none is supplied", async () => {
    const mocks = buildMocks({
      candidates: [makeCandidate(candidateNear)],
      levelsByStore: fullCoverageLevels(),
    });
    const service = await buildService(mocks);

    await service.route(sellingStoreId, undefined, bothLines);

    const filter = mocks.storeFind.mock.calls[0][0] as Record<string, unknown>;
    expect(String(filter["countryId"])).toBe(countryId);
  });

  it("performs one bulk StockLevel read per candidate covering every routed variant", async () => {
    const mocks = buildMocks({
      candidates: [makeCandidate(candidateNear), makeCandidate(candidateFar)],
      levelsByStore: fullCoverageLevels(),
    });
    const service = await buildService(mocks);

    await service.route(sellingStoreId, countryId, bothLines);

    expect(mocks.levelFind).toHaveBeenCalledTimes(2);
    for (const call of mocks.levelFind.mock.calls) {
      const filter = call[0] as Record<string, unknown>;
      const inList = (filter["variantId"] as { $in: Types.ObjectId[] }).$in;
      expect(inList.map(String).sort()).toEqual([variantA, variantB].sort());
      // The per-candidate storeId is the store whose levels are being read.
      const storeKey = String(filter["storeId"]);
      expect([candidateNear, candidateFar]).toContain(storeKey);
    }
  });
});

describe("OrderRoutingService.route() availability coverage (Requirement 27.2)", () => {
  it("selects a store whose availability covers every line, at the exact boundary", async () => {
    const mocks = buildMocks({
      candidates: [makeCandidate(candidateNear)],
      // available for variantA is exactly 3 == qty 3 — boundary qualifies.
      levelsByStore: fullCoverageLevels(),
    });
    const service = await buildService(mocks);

    await expect(
      service.route(sellingStoreId, countryId, bothLines, DELIVERY),
    ).resolves.toEqual({ fulfillingStoreId: candidateNear });
  });

  it("computes availability as onHand - reserved and refuses when a line exceeds it", async () => {
    const mocks = buildMocks({
      candidates: [makeCandidate(candidateNear)],
      levelsByStore: fullCoverageLevels(),
    });
    const service = await buildService(mocks);

    // qty 4 > available 3 (5 - 2): the only candidate is disqualified.
    await expect(
      service.route(sellingStoreId, countryId, [
        { variantId: variantA, qty: 4 },
      ]),
    ).rejects.toThrow(NotFoundException);
  });

  it("excludes a candidate that fails ANY line, even with the better priority", async () => {
    const mocks = buildMocks({
      candidates: [
        makeCandidate(candidateNear, {
          settings: { fulfillmentPriority: 1 },
        }),
        makeCandidate(candidateFar, {
          settings: { fulfillmentPriority: 9 },
        }),
      ],
      levelsByStore: {
        // Near store fails variantB (available 1 < qty 2)…
        [candidateNear]: [
          { variantId: variantA, onHand: 50, reserved: 0 },
          { variantId: variantB, onHand: 3, reserved: 2 },
        ],
        // …far store covers both lines.
        [candidateFar]: fullCoverageLevels()[candidateFar],
      },
    });
    const service = await buildService(mocks);

    await expect(
      service.route(sellingStoreId, countryId, bothLines, DELIVERY),
    ).resolves.toEqual({ fulfillingStoreId: candidateFar });
  });

  it("treats a missing StockLevel row as zero availability, never persisted", async () => {
    const mocks = buildMocks({
      candidates: [makeCandidate(candidateNear)],
      levelsByStore: {}, // no StockLevel documents at all
    });
    const service = await buildService(mocks);

    await expect(
      service.route(sellingStoreId, countryId, bothLines),
    ).rejects.toThrow(NotFoundException);

    // Routing is strictly read-only: only find() exists on the mocked model
    // and it was the sole stock interaction.
    expect(mocks.levelFind).toHaveBeenCalledTimes(1);
    expect(
      (mocks.stockLevelModel as unknown as Record<string, unknown>)
        .findOneAndUpdate,
    ).toBeUndefined();
    expect(
      (mocks.stockLevelModel as unknown as Record<string, unknown>).updateOne,
    ).toBeUndefined();
  });
});

// ─── Requirement 27.3 — priority then haversine distance ordering ────────────

describe("OrderRoutingService.route() ordering (Requirement 27.3)", () => {
  const coverage = fullCoverageLevels();

  it("prefers the lowest fulfillmentPriority regardless of distance", async () => {
    const mocks = buildMocks({
      candidates: [
        makeCandidate(candidateNear, {
          settings: { fulfillmentPriority: 2 },
          address: { lat: DELIVERY.lat, lng: DELIVERY.lng },
        }),
        makeCandidate(candidateFar, {
          settings: { fulfillmentPriority: 1 },
          address: { lat: DELIVERY.lat + 5, lng: DELIVERY.lng + 5 },
        }),
      ],
      levelsByStore: coverage,
    });
    const service = await buildService(mocks);

    await expect(
      service.route(sellingStoreId, countryId, bothLines, DELIVERY),
    ).resolves.toEqual({ fulfillingStoreId: candidateFar });
  });

  it("breaks priority ties by haversine distance to the delivery address", async () => {
    const mocks = buildMocks({
      candidates: [
        makeCandidate(candidateFar, {
          settings: { fulfillmentPriority: 2 },
          address: { lat: DELIVERY.lat + 4, lng: DELIVERY.lng + 4 },
        }),
        makeCandidate(candidateNear, {
          settings: { fulfillmentPriority: 2 },
          address: { lat: DELIVERY.lat + 0.01, lng: DELIVERY.lng + 0.01 },
        }),
      ],
      levelsByStore: coverage,
    });
    const service = await buildService(mocks);

    await expect(
      service.route(sellingStoreId, countryId, bothLines, DELIVERY),
    ).resolves.toEqual({ fulfillingStoreId: candidateNear });
  });

  it("sorts candidates missing fulfillmentPriority last", async () => {
    const mocks = buildMocks({
      candidates: [
        makeCandidate(candidateNear), // no priority → Infinity
        makeCandidate(candidateFar, {
          settings: { fulfillmentPriority: 7 },
        }),
      ],
      levelsByStore: coverage,
    });
    const service = await buildService(mocks);

    await expect(
      service.route(sellingStoreId, countryId, bothLines, DELIVERY),
    ).resolves.toEqual({ fulfillingStoreId: candidateFar });
  });

  it("falls back to priority-only ordering when coordinates are absent", async () => {
    const mocks = buildMocks({
      candidates: [
        makeCandidate(candidateNear, {
          settings: { fulfillmentPriority: 3 },
          address: { lat: DELIVERY.lat + 0.01, lng: DELIVERY.lng + 0.01 },
        }),
        makeCandidate(candidateFar, {
          settings: { fulfillmentPriority: 3 },
          // no address at all — distance term is Infinity
        }),
      ],
      levelsByStore: coverage,
    });
    const service = await buildService(mocks);

    // Both stores lack a usable delivery-vs-store distance pair (no
    // delivery address supplied), so the priority tie resolves to candidate
    // query order deterministically.
    await expect(
      service.route(sellingStoreId, countryId, bothLines, undefined),
    ).resolves.toEqual({ fulfillingStoreId: candidateNear });
  });
});

// ─── Requirement 27.4 — NO_FULFILLING_STORE diagnostics ──────────────────────

describe("OrderRoutingService.route() routing failure (Requirement 27.4)", () => {
  it("throws 404 NO_FULFILLING_STORE with per-variant availability details", async () => {
    const mocks = buildMocks({
      candidates: [makeCandidate(candidateNear), makeCandidate(candidateFar)],
      levelsByStore: {
        // variantA best availability 3 (< qty 3 is a pass, but variantB is
        // the blocker: best availability 1 < qty 2).
        [candidateNear]: [
          { variantId: variantA, onHand: 5, reserved: 2 },
          { variantId: variantB, onHand: 3, reserved: 2 },
        ],
        [candidateFar]: [
          { variantId: variantA, onHand: 1, reserved: 0 },
          { variantId: variantB, onHand: 1, reserved: 0 },
        ],
      },
    });
    const service = await buildService(mocks);

    const promise = service.route(sellingStoreId, countryId, bothLines);
    await expect(promise).rejects.toThrow(NotFoundException);

    try {
      await service.route(sellingStoreId, countryId, bothLines);
    } catch (err) {
      const response = (
        err as { getResponse: () => unknown }
      ).getResponse() as Record<string, unknown>;
      expect(response["code"]).toBe("NO_FULFILLING_STORE");
      const details = response["details"] as Array<Record<string, unknown>>;
      expect(details).toHaveLength(1);
      expect(details[0]["variantId"]).toBe(variantB);
      // Best availability across candidates for variantB is 1.
      expect(details[0]["available"]).toBe(1);
      expect(typeof details[0]["field"]).toBe("string");
      expect(typeof details[0]["message"]).toBe("string");
    }
  });

  it("reports every blocking line (not only the first) with zero availability when stock is absent", async () => {
    const mocks = buildMocks({
      candidates: [makeCandidate(candidateNear)],
      levelsByStore: {},
    });
    const service = await buildService(mocks);

    try {
      await service.route(sellingStoreId, countryId, bothLines);
      throw new Error("expected route() to throw");
    } catch (err) {
      const response = (
        err as { getResponse: () => unknown }
      ).getResponse() as Record<string, unknown>;
      expect(response["code"]).toBe("NO_FULFILLING_STORE");
      const details = response["details"] as Array<Record<string, unknown>>;
      expect(details).toHaveLength(2);
      expect(details.map((d) => d["variantId"]).sort()).toEqual(
        [variantA, variantB].sort(),
      );
      expect(details.every((d) => d["available"] === 0)).toBe(true);
    }
  });

  it("throws NO_FULFILLING_STORE when the country has no physical candidates at all", async () => {
    const mocks = buildMocks({ candidates: [] });
    const service = await buildService(mocks);

    try {
      await service.route(sellingStoreId, countryId, [
        { variantId: variantA, qty: 1 },
      ]);
      throw new Error("expected route() to throw");
    } catch (err) {
      const response = (
        err as { getResponse: () => unknown }
      ).getResponse() as Record<string, unknown>;
      expect(response["code"]).toBe("NO_FULFILLING_STORE");
      expect(mocks.levelFind).not.toHaveBeenCalled();
    }
  });
});

// ─── haversine helper sanity ──────────────────────────────────────────────────

describe("haversineKm", () => {
  it("returns zero for identical points and is symmetric", () => {
    const p = { lat: 6.5, lng: 3.4 };
    const q = { lat: 5.6, lng: 7.9 };
    expect(haversineKm(p, p)).toBeCloseTo(0, 6);
    expect(haversineKm(p, q)).toBeCloseTo(haversineKm(q, p), 9);
  });

  it("orders distances consistently with coordinate proximity", () => {
    const origin = { lat: 6.5, lng: 3.4 };
    const near = { lat: 6.51, lng: 3.41 };
    const far = { lat: 9.0, lng: 8.0 };
    expect(haversineKm(origin, near)).toBeLessThan(haversineKm(origin, far));
  });
});
