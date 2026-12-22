/**
 * Organisation Property Tests
 *
 * Property 10: Slug and isoCode Uniqueness Are Database-Enforced
 * Property 11: Paused Country Rejects New Orders
 * Property 12: Store Code Uniqueness Is Database-Enforced
 * Property 38: No Hard-Delete Endpoints Exist for Protected Collections
 *
 * Validates: Requirements 6.5, 7.4, 7.5, 8.4, 39.1
 */

import { Test } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { ConflictException, MethodNotAllowedException } from "@nestjs/common";
import { OrganisationService } from "./organisation.service";
import { OrganisationController } from "./organisation.controller";
import { Company } from "./schemas/company.schema";
import { Country } from "./schemas/country.schema";
import { Store } from "./schemas/store.schema";
import { AuditService } from "../../core/audit/audit.service";
import { ScopeContext, UserRole } from "../../shared/types/scope-context.types";
import { REDIS_CLIENT } from "../../core/scope/feature-flag.guard";

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeModel(defaults: Record<string, unknown> = {}) {
  return {
    create: jest.fn().mockResolvedValue({ _id: "new-id", ...defaults }),
    findById: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    findByIdAndUpdate: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    find: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
  };
}

const superAdminCtx: ScopeContext = {
  userId: "admin",
  companyId: "c1",
  countryIds: [],
  storeIds: [],
  roles: ["super_admin"],
};

const DUPLICATE_KEY_ERROR = { code: 11000 };

// ─── Test suite ─────────────────────────────────────────────────────────────

describe("Organisation Property Tests", () => {
  let service: OrganisationService;
  let controller: OrganisationController;
  let companyModel: ReturnType<typeof makeModel>;
  let countryModel: ReturnType<typeof makeModel>;
  let storeModel: ReturnType<typeof makeModel>;

  beforeEach(async () => {
    companyModel = makeModel({
      name: "Acme",
      slug: "acme",
      baseCurrency: "NGN",
      status: "active",
    });
    countryModel = makeModel({
      name: "Nigeria",
      isoCode: "NG",
      status: "active",
    });
    storeModel = makeModel({
      name: "Lagos Main",
      code: "LGM",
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
      controllers: [OrganisationController],
    }).compile();

    service = module.get(OrganisationService);
    controller = module.get(OrganisationController);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Property 10: Slug and isoCode Uniqueness Are Database-Enforced
  // ──────────────────────────────────────────────────────────────────────────

  describe("Property 10: Slug and isoCode Uniqueness Are Database-Enforced", () => {
    it("createCompany throws ConflictException when MongoDB signals a duplicate slug (11000)", async () => {
      companyModel.create.mockRejectedValueOnce(DUPLICATE_KEY_ERROR);

      await expect(
        service.createCompany(
          { name: "Acme", slug: "acme", baseCurrency: "NGN" },
          "admin",
        ),
      ).rejects.toThrow(ConflictException);
    });

    it.each(["labi", "store-brand", "my-company", "x", "acme-ng"])(
      'createCompany throws ConflictException for duplicate slug "%s"',
      async (slug) => {
        companyModel.create.mockRejectedValueOnce(DUPLICATE_KEY_ERROR);

        await expect(
          service.createCompany(
            { name: "Any", slug, baseCurrency: "USD" },
            "admin",
          ),
        ).rejects.toThrow(ConflictException);
      },
    );

    it("createCountry throws ConflictException when MongoDB signals a duplicate companyId+isoCode (11000)", async () => {
      countryModel.create.mockRejectedValueOnce(DUPLICATE_KEY_ERROR);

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

    it("createCountry does NOT throw when isoCodes are different (no DB error)", async () => {
      // countryModel.create succeeds (default mock)
      await expect(
        service.createCountry(
          {
            companyId: "000000000000000000000001",
            name: "Ghana",
            isoCode: "GH",
            currency: "GHS",
            minorUnit: 100,
            timeZone: "Africa/Accra",
            language: "en",
            returnWindowDays: 14,
          },
          "admin",
        ),
      ).resolves.toBeDefined();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Property 11: Paused Country Rejects New Orders
  // ──────────────────────────────────────────────────────────────────────────

  describe("Property 11: Paused Country Rejects New Orders", () => {
    it('isCountryPaused() returns true when country.status === "paused"', async () => {
      countryModel.findById.mockReturnValueOnce({
        exec: jest.fn().mockResolvedValue({ status: "paused" }),
      });
      await expect(service.isCountryPaused("country-1")).resolves.toBe(true);
    });

    it('isCountryPaused() returns false when country.status === "active"', async () => {
      countryModel.findById.mockReturnValueOnce({
        exec: jest.fn().mockResolvedValue({ status: "active" }),
      });
      await expect(service.isCountryPaused("country-1")).resolves.toBe(false);
    });

    it('isCountryPaused() returns false when country.status === "archived"', async () => {
      countryModel.findById.mockReturnValueOnce({
        exec: jest.fn().mockResolvedValue({ status: "archived" }),
      });
      await expect(service.isCountryPaused("country-1")).resolves.toBe(false);
    });

    it("isCountryPaused() returns false when country is not found (null)", async () => {
      countryModel.findById.mockReturnValueOnce({
        exec: jest.fn().mockResolvedValue(null),
      });
      await expect(service.isCountryPaused("nonexistent-id")).resolves.toBe(
        false,
      );
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Property 12: Store Code Uniqueness Is Database-Enforced
  // ──────────────────────────────────────────────────────────────────────────

  describe("Property 12: Store Code Uniqueness Is Database-Enforced", () => {
    it("createStore throws ConflictException when MongoDB signals a duplicate countryId+code (11000)", async () => {
      storeModel.create.mockRejectedValueOnce(DUPLICATE_KEY_ERROR);

      await expect(
        service.createStore(
          {
            countryId: "000000000000000000000001",
            companyId: "000000000000000000000002",
            name: "Store A",
            code: "STA",
            type: "physical",
          },
          superAdminCtx,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it("createStore does NOT throw when same code is used in a different country (no DB conflict)", async () => {
      // The DB mock succeeds — same code in a different country is allowed at the DB level
      // because the unique index is compound { countryId, code }
      await expect(
        service.createStore(
          {
            countryId: "000000000000000000000099",
            companyId: "000000000000000000000002",
            name: "Store B",
            code: "STA",
            type: "physical",
          },
          superAdminCtx,
        ),
      ).resolves.toBeDefined();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Property 38: No Hard-Delete Endpoints Exist for Protected Collections
  // ──────────────────────────────────────────────────────────────────────────

  describe("Property 38: No Hard-Delete Endpoints Exist for Protected Collections", () => {
    it("deleteCompany() throws MethodNotAllowedException (405)", () => {
      expect(() => controller.deleteCompany()).toThrow(
        MethodNotAllowedException,
      );
    });

    it("deleteCountry() throws MethodNotAllowedException (405)", () => {
      expect(() => controller.deleteCountry()).toThrow(
        MethodNotAllowedException,
      );
    });

    it("deleteStore() throws MethodNotAllowedException (405)", () => {
      expect(() => controller.deleteStore()).toThrow(MethodNotAllowedException);
    });
  });
});
