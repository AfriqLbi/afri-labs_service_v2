import { Test } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { BadRequestException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Types } from "mongoose";
import { CatalogueService } from "./catalogue.service";
import { CatalogueCacheService } from "./cache/catalogue-cache.service";
import { SizeChartService } from "./size-chart.service";
import { MasterProduct } from "./schemas/master-product.schema";
import { StoreProduct } from "./schemas/store-product.schema";
import { Variant } from "./schemas/variant.schema";
import { StockItemPrice } from "../pricing/schemas/stock-item-price.schema";
import { StockLevel } from "../inventory/schemas/stock-level.schema";
import { ScopeContext } from "../../shared/types/scope-context.types";

// Valid 24-char hex ids (safe for `new Types.ObjectId(...)`)
const COMPANY_ID = "aaaaaaaaaaaaaaaaaaaaaaaa";
const STORE_ID = "bbbbbbbbbbbbbbbbbbbbbbbb";
const MASTER_A_ID = "cccccccccccccccccccccccc";
const MASTER_B_ID = "dddddddddddddddddddddddd";
const STORE_1_ID = "eeeeeeeeeeeeeeeeeeeeeeee";
const STORE_2_ID = "ffffffffffffffffffffffff";

const superAdminCtx: ScopeContext = {
  userId: "admin",
  companyId: "global",
  countryIds: [],
  storeIds: [],
  roles: ["super_admin"],
};

const managerCtx: ScopeContext = {
  userId: "mgr",
  companyId: COMPANY_ID,
  countryIds: [],
  storeIds: [],
  roles: ["country_manager"],
};

// ─── Mock models ─────────────────────────────────────────────────────────────

interface Chain {
  exec: jest.Mock;
  sort: jest.Mock;
  skip: jest.Mock;
  limit: jest.Mock;
}

function chain(result: unknown): Chain {
  const c = {
    exec: jest.fn().mockResolvedValue(result),
    sort: jest.fn().mockReturnValue(null),
    skip: jest.fn().mockReturnValue(null),
    limit: jest.fn().mockReturnValue(null),
  } as unknown as Record<string, jest.Mock>;
  // Make each builder return the same chainable object so
  // find().sort().skip().limit().exec() resolves.
  c.sort.mockImplementation(() => c);
  c.skip.mockImplementation(() => c);
  c.limit.mockImplementation(() => c);
  return c as unknown as Chain;
}

function makeMasterModel(
  docs: unknown[] = [],
  total: number = docs.length,
): {
  find: jest.Mock;
  countDocuments: jest.Mock;
  create: jest.Mock;
  findById: jest.Mock;
  findByIdAndUpdate: jest.Mock;
  lastChain: () => Chain | null;
} {
  let lastChain: Chain | null = null;
  return {
    find: jest.fn().mockImplementation(() => {
      lastChain = chain(docs);
      return lastChain;
    }),
    countDocuments: jest.fn().mockImplementation(() => chain(total)),
    create: jest.fn(),
    findById: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    findByIdAndUpdate: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    lastChain: () => lastChain,
  };
}

function makeStoreModel(rows: unknown[] = []): {
  find: jest.Mock;
  aggregate: jest.Mock;
  create: jest.Mock;
  findOne: jest.Mock;
  findById: jest.Mock;
} {
  return {
    find: jest.fn().mockImplementation(() => chain([])),
    aggregate: jest.fn().mockImplementation(() => chain(rows)),
    create: jest.fn(),
    findOne: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    findById: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
  };
}

function makeVariantModel(): { find: jest.Mock; create: jest.Mock } {
  return {
    find: jest.fn().mockImplementation(() => chain([])),
    create: jest.fn(),
  };
}

function makeGenericModel(): Record<string, jest.Mock> {
  return {
    create: jest.fn(),
    find: jest.fn().mockImplementation(() => chain([])),
    findOne: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
  };
}

// ─── Test suite ─────────────────────────────────────────────────────────────

describe("CatalogueService — master product listing", () => {
  let service: CatalogueService;
  let masterModel: ReturnType<typeof makeMasterModel>;
  let storeModel: ReturnType<typeof makeStoreModel>;

  const MASTER_A = new Types.ObjectId(MASTER_A_ID);
  const MASTER_B = new Types.ObjectId(MASTER_B_ID);

  const masterDocs = [
    {
      _id: MASTER_A,
      companyId: new Types.ObjectId(COMPANY_ID),
      name: "Ankara Gown",
      description: "Long Ankara gown",
      category: "gowns",
      categories: ["gowns", "occasions"],
      gender: "women",
      stockMode: "ready_stock",
      tags: ["ankara"],
      toObject: () => ({
        createdAt: new Date("2024-02-01T00:00:00Z"),
        updatedAt: new Date("2024-02-01T00:00:00Z"),
      }),
    },
    {
      _id: MASTER_B,
      companyId: new Types.ObjectId(COMPANY_ID),
      name: "Leather Loafers",
      description: null,
      category: "shoes",
      categories: ["shoes"],
      gender: "unisex",
      stockMode: "made_to_order",
      tags: [],
      toObject: () => ({
        createdAt: new Date("2024-01-01T00:00:00Z"),
        updatedAt: new Date("2024-01-01T00:00:00Z"),
      }),
    },
  ];

  const usageRows = [
    {
      _id: MASTER_A,
      storeProductCount: 3,
      storeIds: [
        new Types.ObjectId(STORE_1_ID),
        new Types.ObjectId(STORE_2_ID),
      ],
    },
    {
      _id: MASTER_B,
      storeProductCount: 1,
      storeIds: [new Types.ObjectId(STORE_2_ID)],
    },
  ];

  beforeEach(async () => {
    masterModel = makeMasterModel(masterDocs, 42);
    storeModel = makeStoreModel(usageRows);

    const module = await Test.createTestingModule({
      providers: [
        CatalogueService,
        {
          provide: CatalogueCacheService,
          useValue: {
            get: async () => null,
            set: async () => undefined,
            invalidate: async () => undefined,
          },
        },
        {
          provide: SizeChartService,
          useValue: { validateAttributes: async () => [] },
        },
        {
          provide: getModelToken(MasterProduct.name),
          useValue: masterModel,
        },
        {
          provide: getModelToken(StoreProduct.name),
          useValue: storeModel,
        },
        {
          provide: getModelToken(Variant.name),
          useValue: makeVariantModel(),
        },
        {
          provide: getModelToken(StockItemPrice.name),
          useValue: makeGenericModel(),
        },
        {
          provide: getModelToken(StockLevel.name),
          useValue: makeGenericModel(),
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue("test-cloud") },
        },
      ],
    }).compile();

    service = module.get(CatalogueService);
  });

  // ─── Company scoping ─────────────────────────────────────────────────────

  it("scopes the listing to the caller's valid companyId ObjectId", async () => {
    const result = await service.listMasterProducts({}, managerCtx);

    const filter = masterModel.find.mock.calls[0][0] as Record<string, unknown>;
    expect(filter["companyId"]).toBeInstanceOf(Types.ObjectId);
    expect(String(filter["companyId"])).toBe(COMPANY_ID);

    // Newest-first ordering and default paging
    expect(masterModel.lastChain()?.sort).toHaveBeenCalledWith({
      createdAt: -1,
    });
    expect(masterModel.lastChain()?.skip).toHaveBeenCalledWith(0);
    expect(masterModel.lastChain()?.limit).toHaveBeenCalledWith(20);

    expect(result.total).toBe(42);
    expect(result.limit).toBe(20);
    expect(result.skip).toBe(0);
  });

  it("lists unscoped for super_admin carrying the 'global' companyId sentinel", async () => {
    const result = await service.listMasterProducts({}, superAdminCtx);

    const filter = masterModel.find.mock.calls[0][0] as Record<string, unknown>;
    expect(filter["companyId"]).toBeUndefined();
    expect(result.items).toHaveLength(2);
  });

  it("returns no rows for a non-super_admin with an unresolvable companyId scope instead of casting it", async () => {
    const scopelessCtx: ScopeContext = {
      ...managerCtx,
      companyId: "not-a-company-id",
    };

    const result = await service.listMasterProducts({}, scopelessCtx);

    const filter = masterModel.find.mock.calls[0][0] as Record<string, unknown>;
    expect(filter["companyId"]).toEqual({ $in: [] });
    expect(result.items).toHaveLength(2); // mocked docs; the filter is what is asserted
  });

  // ─── Filters ─────────────────────────────────────────────────────────────

  it("matches category through categories[] OR the legacy category string", async () => {
    await service.listMasterProducts({ category: "shoes" }, superAdminCtx);

    const filter = masterModel.find.mock.calls[0][0] as Record<string, unknown>;
    const andClauses = filter["$and"] as Array<{ $or: unknown[] }>;
    expect(andClauses[0].$or).toEqual([
      { categories: { $in: ["shoes"] } },
      { category: "shoes" },
    ]);
  });

  it("fans gender 'men' out to also match unisex masters", async () => {
    await service.listMasterProducts({ gender: "men" }, superAdminCtx);

    const filter = masterModel.find.mock.calls[0][0] as Record<string, unknown>;
    expect(filter["gender"]).toEqual({ $in: ["men", "unisex"] });
  });

  it("treats an explicit unisex gender filter as an exact match", async () => {
    await service.listMasterProducts({ gender: "unisex" }, superAdminCtx);

    const filter = masterModel.find.mock.calls[0][0] as Record<string, unknown>;
    expect(filter["gender"]).toBe("unisex");
  });

  it("escapes client-supplied search text before using it as a regex", async () => {
    await service.listMasterProducts({ q: "Gown (Blue)" }, superAdminCtx);

    const filter = masterModel.find.mock.calls[0][0] as Record<string, unknown>;
    const andClauses = filter["$and"] as Array<{
      $or: Array<{ name: { $regex: string; $options: string } }>;
    }>;
    expect(andClauses[0].$or[0].name.$regex).toBe("Gown \\(Blue\\)");
    expect(andClauses[0].$or[0].name.$options).toBe("i");
  });

  // ─── Paging ──────────────────────────────────────────────────────────────

  it("clamps an oversized limit to 1000 and floors skip at 0", async () => {
    const result = await service.listMasterProducts(
      { limit: 2000, skip: -5 },
      superAdminCtx,
    );

    expect(masterModel.lastChain()?.limit).toHaveBeenCalledWith(1000);
    expect(masterModel.lastChain()?.skip).toHaveBeenCalledWith(0);
    expect(result.limit).toBe(1000);
    expect(result.skip).toBe(0);
  });

  // ─── Master update (explicit clears) ─────────────────────────────────────

  const captureMasterUpdate = () => {
    const updates: Record<string, unknown>[] = [];
    masterModel.findByIdAndUpdate.mockImplementation(
      (_id: unknown, update: Record<string, unknown>) => {
        updates.push(update);
        return { exec: jest.fn().mockResolvedValue({}) };
      },
    );
    return () => updates[updates.length - 1];
  };

  it("$sets an empty description and null gender as explicit clears", async () => {
    const lastUpdate = captureMasterUpdate();

    await service.updateMasterProduct(
      MASTER_A_ID,
      {
        name: "Renamed Gown",
        description: "",
        categories: [],
        gender: null,
        stockMode: "made_to_order",
        tags: [],
      },
      superAdminCtx,
    );

    const set = lastUpdate()?.["$set"] as Record<string, unknown>;
    expect(set["name"]).toBe("Renamed Gown");
    expect(set["description"]).toBeNull();
    expect(set["gender"]).toBeNull();
    expect(set["categories"]).toEqual([]);
    expect(set["stockMode"]).toBe("made_to_order");
    expect(set["tags"]).toEqual([]);
  });

  it("keeps fields the DTO does not carry out of the $set", async () => {
    const lastUpdate = captureMasterUpdate();

    await service.updateMasterProduct(
      MASTER_A_ID,
      { name: "Renamed Gown" },
      superAdminCtx,
    );

    expect(lastUpdate()?.["$set"]).toEqual({ name: "Renamed Gown" });
  });

  // ─── Store usage enrichment ──────────────────────────────────────────────

  it("derives storeProductCount and storeIds from a single grouped aggregation", async () => {
    const result = await service.listMasterProducts({}, superAdminCtx);

    expect(storeModel.aggregate).toHaveBeenCalledTimes(1);
    const pipeline = storeModel.aggregate.mock.calls[0][0] as Array<{
      $match?: { masterProductId: { $in: Types.ObjectId[] } };
      $group?: Record<string, unknown>;
    }>;
    expect(pipeline[0].$match?.masterProductId.$in.map(String)).toEqual([
      MASTER_A_ID,
      MASTER_B_ID,
    ]);
    expect(pipeline[1].$group?.["_id"]).toBe("$masterProductId");

    const ankara = result.items.find((i) => i.name === "Ankara Gown");
    expect(ankara).toBeDefined();
    expect(ankara?.id).toBe(MASTER_A_ID);
    expect(ankara?.companyId).toBe(COMPANY_ID);
    expect(ankara?.categories).toEqual(["gowns", "occasions"]);
    expect(ankara?.gender).toBe("women");
    expect(ankara?.stockMode).toBe("ready_stock");
    expect(ankara?.storeProductCount).toBe(3);
    expect(ankara?.storeIds).toEqual([STORE_1_ID, STORE_2_ID]);

    const loafers = result.items.find((i) => i.name === "Leather Loafers");
    expect(loafers?.storeProductCount).toBe(1);
    expect(loafers?.storeIds).toEqual([STORE_2_ID]);
  });

  // ─── Store product listing masterProductId filter ─────────────────────────

  it("applies a valid masterProductId filter to the store product listing", async () => {
    await service.listProducts(STORE_ID, { masterProductId: MASTER_A_ID });

    const filter = storeModel.find.mock.calls[0][0] as Record<string, unknown>;
    const masterFilter = filter["masterProductId"] as { $in: Types.ObjectId[] };
    expect(masterFilter.$in.map(String)).toEqual([MASTER_A_ID]);
    expect(filter["storeId"]).toBeInstanceOf(Types.ObjectId);
    expect(String(filter["storeId"])).toBe(STORE_ID);
  });

  it("rejects an invalid masterProductId with BadRequestException before querying", async () => {
    await expect(
      service.listProducts(STORE_ID, { masterProductId: "global" }),
    ).rejects.toThrow(BadRequestException);
    expect(storeModel.find).not.toHaveBeenCalled();
  });
});
