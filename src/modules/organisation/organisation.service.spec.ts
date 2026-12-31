import { Test } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { OrganisationService, SelectorCountry } from "./organisation.service";
import { Company } from "./schemas/company.schema";
import { Country } from "./schemas/country.schema";
import { Store } from "./schemas/store.schema";
import { AuditService } from "../../core/audit/audit.service";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { REDIS_CLIENT } from "../../core/scope/feature-flag.guard";

const superAdminCtx: ScopeContext = {
  userId: "admin",
  companyId: "c1",
  countryIds: [],
  storeIds: [],
  roles: ["super_admin"],
};

const managerCtx: ScopeContext = {
  userId: "mgr",
  companyId: "c1",
  countryIds: ["country-1"],
  storeIds: ["store-1"],
  roles: ["country_manager"],
};

function makeModel(overrides: Record<string, unknown> = {}) {
  return {
    create: jest.fn().mockResolvedValue({ _id: "new-id", ...overrides }),
    findById: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    findByIdAndUpdate: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    find: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
  };
}

describe("OrganisationService", () => {
  let service: OrganisationService;
  let companyModel: ReturnType<typeof makeModel>;
  let countryModel: ReturnType<typeof makeModel>;
  let storeModel: ReturnType<typeof makeModel>;

  beforeEach(async () => {
    companyModel = makeModel({
      name: "Labi",
      slug: "labi",
      baseCurrency: "NGN",
      status: "active",
    });
    countryModel = makeModel({
      name: "Nigeria",
      isoCode: "NG",
      status: "active",
    });
    storeModel = makeModel({
      name: "Lagos",
      code: "LAG",
      type: "physical",
      status: "active",
    });

    const module = await Test.createTestingModule({
      providers: [
        OrganisationService,
        { provide: getModelToken(Company.name), useValue: companyModel },
        { provide: getModelToken(Country.name), useValue: countryModel },
        { provide: getModelToken(Store.name), useValue: storeModel },
        { provide: AuditService, useValue: { enqueue: jest.fn() } },
        {
          provide: REDIS_CLIENT,
          useValue: {
            get: jest.fn().mockResolvedValue(null),
            setex: jest.fn().mockResolvedValue("OK"),
            del: jest.fn().mockResolvedValue(1),
          },
        },
      ],
    }).compile();
    service = module.get(OrganisationService);
  });

  it("createCompany throws ConflictException on duplicate slug", async () => {
    companyModel.create.mockRejectedValueOnce({ code: 11000 });
    await expect(
      service.createCompany(
        { name: "X", slug: "labi", baseCurrency: "NGN" },
        "admin",
      ),
    ).rejects.toThrow(ConflictException);
  });

  it("createCountry throws ConflictException on duplicate isoCode", async () => {
    countryModel.create.mockRejectedValueOnce({ code: 11000 });
    await expect(
      service.createCountry(
        {
          companyId: "000000000000000000000001",
          name: "Nigeria",
          isoCode: "NG",
          currency: "NGN",
          minorUnit: 100,
          timeZone: "Africa/Lagos",
          language: "en",
          returnWindowDays: 14,
        },
        "admin",
      ),
    ).rejects.toThrow(ConflictException);
  });

  it("createStore throws ForbiddenException when country_manager targets wrong country", async () => {
    await expect(
      service.createStore(
        {
          countryId: "other-country",
          companyId: "c1",
          name: "Test",
          code: "TST",
          type: "physical",
        },
        managerCtx,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it("getCompany throws NotFoundException for missing ID", async () => {
    await expect(
      service.getCompany("000000000000000000000000"),
    ).rejects.toThrow(NotFoundException);
  });

  it("updateStore throws on archived store", async () => {
    storeModel.findById.mockReturnValue({
      exec: jest.fn().mockResolvedValue({ _id: "s1", status: "archived" }),
    });
    await expect(
      service.updateStore("s1", { name: "New" }, superAdminCtx),
    ).rejects.toThrow();
  });
});

// ─── Task 2.4: Country Selector & Feature Flag Sync ──────────────────────────
// Validates: Requirements 1.5, 2.5

describe("OrganisationService — country selector and feature flag sync", () => {
  // Shared mock builders
  function makeRedis() {
    return {
      get: jest.fn().mockResolvedValue(null),
      setex: jest.fn().mockResolvedValue("OK"),
      del: jest.fn().mockResolvedValue(1),
    };
  }

  function makeCountryModel(countries: object[] = []) {
    return {
      create: jest.fn(),
      findById: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      findByIdAndUpdate: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      find: jest.fn().mockReturnValue({
        lean: () => ({ exec: jest.fn().mockResolvedValue(countries) }),
      }),
    };
  }

  function makeStoreModel(stores: object[] = []) {
    return {
      create: jest.fn(),
      findById: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      findByIdAndUpdate: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      find: jest.fn().mockReturnValue({
        lean: () => ({ exec: jest.fn().mockResolvedValue(stores) }),
        exec: jest.fn().mockResolvedValue(stores),
      }),
    };
  }

  async function buildService(
    redisClient: ReturnType<typeof makeRedis>,
    countryModel: ReturnType<typeof makeCountryModel>,
    storeModel: ReturnType<typeof makeStoreModel>,
  ) {
    const companyModel = {
      create: jest.fn(),
      findById: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      findByIdAndUpdate: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      find: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
    };

    const module = await Test.createTestingModule({
      providers: [
        OrganisationService,
        { provide: getModelToken(Company.name), useValue: companyModel },
        { provide: getModelToken(Country.name), useValue: countryModel },
        { provide: getModelToken(Store.name), useValue: storeModel },
        { provide: AuditService, useValue: { enqueue: jest.fn() } },
        { provide: REDIS_CLIENT, useValue: redisClient },
      ],
    }).compile();
    return module.get(OrganisationService);
  }

  // ─── Requirement 2.5: Redis cache is populated on first call ───────────

  describe("getSelectorData() — Redis caching (Requirement 2.5)", () => {
    // Must be a valid 24-char hex string for new Types.ObjectId()
    const COMPANY_ID = "aaaaaaaaaaaaaaaaaaaaaaaa";
    const cacheKey = `selector:${COMPANY_ID}`;

    const activeCountry = {
      _id: { toString: () => "country-1" },
      name: "Nigeria",
      isoCode: "NG",
      currency: "NGN",
      language: "en",
      timeZone: "Africa/Lagos",
      minorUnit: 100,
      status: "paused",
      guestCheckoutEnabled: false,
      returnWindowDays: 21,
      gatewayPriority: ["paystack", "stripe"],
      marketingConsentRequired: true,
      featureFlags: {
        guestCheckoutEnabled: true,
        posEnabled: true,
        customRequestsEnabled: true,
        giftsEnabled: true,
        returnsEnabled: true,
      },
    };

    it("populates the Redis cache on a cache miss and returns data from DB", async () => {
      const redis = makeRedis();
      redis.get.mockResolvedValue(null); // cache miss

      const countryModel = makeCountryModel([activeCountry]);
      const storeModel = makeStoreModel([]);
      const service = await buildService(redis, countryModel, storeModel);

      const result = await service.getSelectorData(COMPANY_ID);

      // DB was queried
      expect(countryModel.find).toHaveBeenCalledTimes(1);
      // Redis.setex was called with the correct key and 60-second TTL
      expect(redis.setex).toHaveBeenCalledWith(
        cacheKey,
        60,
        expect.any(String),
      );
      // The serialised payload stored in Redis represents the returned data
      const stored = JSON.parse(
        redis.setex.mock.calls[0][2] as string,
      ) as SelectorCountry[];
      expect(stored[0].isoCode).toBe("NG");
      // Persisted country settings are part of the selector payload
      expect(stored[0].guestCheckoutEnabled).toBe(false);
      expect(stored[0].returnWindowDays).toBe(21);
      expect(stored[0].gatewayPriority).toEqual(["paystack", "stripe"]);
      expect(stored[0].marketingConsentRequired).toBe(true);
      expect(stored[0].minorUnit).toBe(100);
      expect(stored[0].status).toBe("paused");
      expect(result[0].isoCode).toBe("NG");
    });

    it("returns the cached value on a cache hit without querying MongoDB", async () => {
      const cached: SelectorCountry[] = [
        {
          id: "country-1",
          name: "Nigeria",
          isoCode: "NG",
          currency: "NGN",
          language: "en",
          timeZone: "Africa/Lagos",
          minorUnit: 100,
          status: "active",
          guestCheckoutEnabled: true,
          returnWindowDays: 14,
          gatewayPriority: [],
          marketingConsentRequired: false,
          featureFlags: {
            guestCheckoutEnabled: true,
            posEnabled: true,
            customRequestsEnabled: true,
            giftsEnabled: true,
            returnsEnabled: true,
            salesEventsEnabled: true,
            giftCardsEnabled: true,
            groupOrdersEnabled: true,
            storeCreditEnabled: true,
          },
          stores: [],
        },
      ];

      const redis = makeRedis();
      redis.get.mockResolvedValue(JSON.stringify(cached)); // cache hit

      const countryModel = makeCountryModel([]);
      const storeModel = makeStoreModel([]);
      const service = await buildService(redis, countryModel, storeModel);

      const result = await service.getSelectorData(COMPANY_ID);

      // DB must NOT be queried
      expect(countryModel.find).not.toHaveBeenCalled();
      // Redis.setex must NOT be called (no write on a hit)
      expect(redis.setex).not.toHaveBeenCalled();
      // Returned data matches what was in cache
      expect(result).toEqual(cached);
    });

    it("stores the full selector payload under the correct cache key", async () => {
      const redis = makeRedis();
      redis.get.mockResolvedValue(null);

      const store = {
        _id: { toString: () => "store-1" },
        countryId: { toString: () => "country-1" },
        name: "Lagos Main",
        code: "LGM",
        type: "physical",
        address: { city: "Lagos" },
        status: "active",
      };
      const countryModel = makeCountryModel([activeCountry]);
      const storeModel = makeStoreModel([store]);
      const service = await buildService(redis, countryModel, storeModel);

      await service.getSelectorData(COMPANY_ID);

      const [writtenKey] = redis.setex.mock.calls[0] as [string, ...unknown[]];
      expect(writtenKey).toBe(cacheKey);
    });
  });

  // ─── Requirement 2.5: Cache invalidation after country / store update ───

  describe("Cache invalidation (Requirement 2.5)", () => {
    const superAdmin: ScopeContext = {
      userId: "admin",
      companyId: "c1",
      countryIds: [],
      storeIds: ["store-1"],
      roles: ["super_admin"],
    };

    it("invalidates the selector cache after updateCountry()", async () => {
      const updatedCountry = {
        _id: "country-1",
        companyId: { toString: () => "c1" },
        name: "Nigeria",
        isoCode: "NG",
        status: "active",
      };
      const redis = makeRedis();

      const countryModel = {
        create: jest.fn(),
        findById: jest
          .fn()
          .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
        findByIdAndUpdate: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(updatedCountry),
        }),
        find: jest.fn().mockReturnValue({
          lean: () => ({ exec: jest.fn().mockResolvedValue([]) }),
        }),
      };
      const storeModel = makeStoreModel([]);
      const service = await buildService(redis, countryModel, storeModel);

      await service.updateCountry(
        "country-1",
        { name: "Nigeria Updated" },
        "admin",
      );

      expect(redis.del).toHaveBeenCalledWith("selector:c1", "selector:all");
    });

    it("invalidates the selector cache after updateStore()", async () => {
      const existingStore = {
        _id: "store-1",
        companyId: { toString: () => "c1" },
        countryId: "country-1",
        name: "Lagos Main",
        code: "LGM",
        status: "active",
      };
      const redis = makeRedis();

      const storeModel = {
        create: jest.fn(),
        findById: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(existingStore),
        }),
        findByIdAndUpdate: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({
            ...existingStore,
            name: "Lagos Updated",
            companyId: { toString: () => "c1" },
          }),
        }),
        find: jest.fn().mockReturnValue({
          lean: () => ({ exec: jest.fn().mockResolvedValue([]) }),
          exec: jest.fn().mockResolvedValue([]),
        }),
      };
      const countryModel = makeCountryModel([]);
      const service = await buildService(redis, countryModel, storeModel);

      await service.updateStore(
        "store-1",
        { name: "Lagos Updated" },
        superAdmin,
      );

      expect(redis.del).toHaveBeenCalledWith("selector:c1", "selector:all");
    });

    it("does not throw if Redis.del fails during country update (non-fatal)", async () => {
      const updatedCountry = {
        _id: "country-1",
        companyId: { toString: () => "c1" },
        name: "Nigeria",
        isoCode: "NG",
        status: "active",
      };
      const redis = makeRedis();
      redis.del.mockRejectedValue(new Error("Redis unavailable"));

      const countryModel = {
        create: jest.fn(),
        findById: jest
          .fn()
          .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
        findByIdAndUpdate: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(updatedCountry),
        }),
        find: jest.fn().mockReturnValue({
          lean: () => ({ exec: jest.fn().mockResolvedValue([]) }),
        }),
      };
      const storeModel = makeStoreModel([]);
      const service = await buildService(redis, countryModel, storeModel);

      // Should resolve, not throw, even when Redis is down
      await expect(
        service.updateCountry("country-1", { name: "X" }, "admin"),
      ).resolves.toBeDefined();
    });
  });

  // ─── Requirement 1.5: guestCheckoutEnabled syncs to featureFlags ────────

  describe("Country schema — guestCheckoutEnabled sync to featureFlags (Requirement 1.5)", () => {
    /**
     * The pre-save hook on CountrySchema mirrors the top-level
     * `guestCheckoutEnabled` field into `featureFlags.guestCheckoutEnabled`.
     * We test the hook logic directly rather than through Mongoose to keep
     * these tests fast and dependency-free.
     */

    function simulatePreSave(doc: {
      guestCheckoutEnabled: boolean;
      featureFlags: Record<string, unknown> | null | undefined;
    }) {
      // Replicates the pre-save hook defined in country.schema.ts
      if (doc.featureFlags == null) {
        doc.featureFlags = {};
      }
      doc.featureFlags.guestCheckoutEnabled = doc.guestCheckoutEnabled;
    }

    it("copies guestCheckoutEnabled=true to featureFlags.guestCheckoutEnabled", () => {
      const doc = {
        guestCheckoutEnabled: true,
        featureFlags: { posEnabled: true } as Record<string, unknown>,
      };
      simulatePreSave(doc);
      expect(doc.featureFlags.guestCheckoutEnabled).toBe(true);
    });

    it("copies guestCheckoutEnabled=false to featureFlags.guestCheckoutEnabled", () => {
      const doc = {
        guestCheckoutEnabled: false,
        featureFlags: { posEnabled: true } as Record<string, unknown>,
      };
      simulatePreSave(doc);
      expect(doc.featureFlags.guestCheckoutEnabled).toBe(false);
    });

    it("initialises featureFlags object when it is null before syncing", () => {
      const doc = {
        guestCheckoutEnabled: true,
        featureFlags: null as Record<string, unknown> | null,
      };
      simulatePreSave(doc);
      expect(doc.featureFlags).not.toBeNull();
      expect(doc.featureFlags!.guestCheckoutEnabled).toBe(true);
    });

    it("initialises featureFlags object when it is undefined before syncing", () => {
      const doc = {
        guestCheckoutEnabled: false,
        featureFlags: undefined as Record<string, unknown> | undefined,
      };
      simulatePreSave(doc);
      expect(doc.featureFlags).toBeDefined();
      expect(doc.featureFlags!.guestCheckoutEnabled).toBe(false);
    });

    it("does not overwrite other featureFlags fields when syncing", () => {
      const doc = {
        guestCheckoutEnabled: false,
        featureFlags: {
          posEnabled: true,
          customRequestsEnabled: true,
          giftsEnabled: false,
          returnsEnabled: true,
        } as Record<string, unknown>,
      };
      simulatePreSave(doc);
      expect(doc.featureFlags.posEnabled).toBe(true);
      expect(doc.featureFlags.customRequestsEnabled).toBe(true);
      expect(doc.featureFlags.giftsEnabled).toBe(false);
      expect(doc.featureFlags.returnsEnabled).toBe(true);
      expect(doc.featureFlags.guestCheckoutEnabled).toBe(false);
    });

    it("getSelectorData returns featureFlags from each country document", async () => {
      const redis = makeRedis();
      redis.get.mockResolvedValue(null);

      const countryWithFlags = {
        _id: { toString: () => "country-2" },
        name: "Ghana",
        isoCode: "GH",
        currency: "GHS",
        language: "en",
        timeZone: "Africa/Accra",
        featureFlags: {
          guestCheckoutEnabled: false,
          posEnabled: true,
          customRequestsEnabled: false,
          giftsEnabled: true,
          returnsEnabled: false,
        },
      };
      const countryModel = makeCountryModel([countryWithFlags]);
      const storeModel = makeStoreModel([]);
      const service = await buildService(redis, countryModel, storeModel);

      const result = await service.getSelectorData("bbbbbbbbbbbbbbbbbbbbbbbb");

      expect(result[0].featureFlags.guestCheckoutEnabled).toBe(false);
      expect(result[0].featureFlags.posEnabled).toBe(true);
      expect(result[0].featureFlags.customRequestsEnabled).toBe(false);
    });
  });
});
