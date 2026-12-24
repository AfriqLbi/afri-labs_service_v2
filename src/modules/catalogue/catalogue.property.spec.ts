/**
 * Catalogue Property Tests
 *
 * Property 39: Variant SKU Uniqueness Is Database-Enforced
 * Property 38: No Hard-Delete Endpoints Exist for Protected Collections
 *
 * Validates: Requirements 14.5, 15.2, 39.1
 */

import { CatalogueCacheService } from "./cache/catalogue-cache.service";
import { Test } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { ConflictException, MethodNotAllowedException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import fc from "fast-check";
import { CatalogueService } from "./catalogue.service";
import { CatalogueController } from "./catalogue.controller";
import { SizeChartService } from "./size-chart.service";
import { MasterProduct } from "./schemas/master-product.schema";
import { StoreProduct } from "./schemas/store-product.schema";
import { Variant } from "./schemas/variant.schema";
import { SizeChart } from "./schemas/size-chart.schema";
import { StockItemPrice } from "../pricing/schemas/stock-item-price.schema";
import { StockLevel } from "../inventory/schemas/stock-level.schema";
import { ScopeContext } from "../../shared/types/scope-context.types";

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
    findOne: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
  };
}

const superAdminCtx: ScopeContext = {
  userId: "admin-1",
  companyId: "company-1",
  countryIds: [],
  storeIds: [],
  roles: ["super_admin"],
};

const storeManagerCtx: ScopeContext = {
  userId: "manager-1",
  companyId: "company-1",
  countryIds: ["000000000000000000000001"],
  storeIds: ["000000000000000000000002"],
  roles: ["store_manager"],
};

const DUPLICATE_KEY_ERROR = { code: 11000 };

// ─── Test suite ─────────────────────────────────────────────────────────────

describe("Catalogue Property Tests", () => {
  let service: CatalogueService;
  let controller: CatalogueController;
  let masterProductModel: ReturnType<typeof makeModel>;
  let storeProductModel: ReturnType<typeof makeModel>;
  let variantModel: ReturnType<typeof makeModel>;

  beforeEach(async () => {
    masterProductModel = makeModel({ name: "T-Shirt", companyId: "c1" });
    storeProductModel = makeModel({
      name: "T-Shirt Lagos",
      storeId: "000000000000000000000002",
    });
    variantModel = makeModel({
      sku: "TSH-L-BLK",
      storeId: "000000000000000000000002",
    });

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
          // Size chart validation is not under test here — stub it to accept.
          provide: SizeChartService,
          useValue: {
            validateAttributes: async () => [],
            getChart: async () => null,
          },
        },
        {
          provide: getModelToken(MasterProduct.name),
          useValue: masterProductModel,
        },
        {
          provide: getModelToken(StoreProduct.name),
          useValue: storeProductModel,
        },
        { provide: getModelToken(Variant.name), useValue: variantModel },
        { provide: getModelToken(SizeChart.name), useValue: makeModel() },
        {
          provide: getModelToken(StockItemPrice.name),
          useValue: makeModel(),
        },
        { provide: getModelToken(StockLevel.name), useValue: makeModel() },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue("test-cloud") },
        },
      ],
      controllers: [CatalogueController],
    }).compile();

    service = module.get(CatalogueService);
    controller = module.get(CatalogueController);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Property 39: Variant SKU Uniqueness Is Database-Enforced
  // ──────────────────────────────────────────────────────────────────────────

  describe("Property 39: Variant SKU Uniqueness Is Database-Enforced", () => {
    /**
     * **Validates: Requirements 15.2**
     *
     * For any storeId and sku pair, when MongoDB signals a duplicate key
     * error (code 11000) on the second insert, the service must throw
     * ConflictException (HTTP 409).
     */
    it("throws ConflictException when MongoDB signals a duplicate storeId+sku (11000)", async () => {
      variantModel.create.mockRejectedValueOnce(DUPLICATE_KEY_ERROR);

      await expect(
        service.createVariant(
          {
            storeProductId: "000000000000000000000001",
            storeId: "000000000000000000000002",
            sku: "TSH-L-BLK",
          },
          superAdminCtx,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it("property: for any sku string, duplicate key error always maps to ConflictException", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.stringMatching(/^[A-Z0-9-]{3,20}$/),
          async (sku: string) => {
            variantModel.create.mockRejectedValueOnce(DUPLICATE_KEY_ERROR);

            await expect(
              service.createVariant(
                {
                  storeProductId: "000000000000000000000001",
                  storeId: "000000000000000000000002",
                  sku,
                },
                superAdminCtx,
              ),
            ).rejects.toThrow(ConflictException);
          },
        ),
        { numRuns: 20 },
      );
    });

    it("does NOT throw ConflictException when no DB error occurs (SKU is unique)", async () => {
      // variantModel.create succeeds by default mock
      await expect(
        service.createVariant(
          {
            storeProductId: "000000000000000000000001",
            storeId: "000000000000000000000002",
            sku: "TSH-M-RED",
          },
          superAdminCtx,
        ),
      ).resolves.toBeDefined();
    });

    it("property: successful variant creation succeeds for store_manager scope", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.stringMatching(/^[A-Z0-9-]{3,15}$/),
          async (sku: string) => {
            // No DB error — creation should succeed
            await expect(
              service.createVariant(
                {
                  storeProductId: "000000000000000000000001",
                  storeId: "000000000000000000000002",
                  sku,
                },
                storeManagerCtx,
              ),
            ).resolves.toBeDefined();
          },
        ),
        { numRuns: 10 },
      );
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Property 38: No Hard-Delete Endpoints Exist for Protected Collections
  // ──────────────────────────────────────────────────────────────────────────

  describe("Property 38: No Hard-Delete Endpoints Exist for Protected Collections", () => {
    /**
     * **Validates: Requirements 39.1**
     *
     * DELETE handlers on master-products, products, and variants must all
     * throw MethodNotAllowedException (HTTP 405) without touching the
     * database.
     */
    it("deleteMasterProduct() throws MethodNotAllowedException (405)", () => {
      expect(() => controller.deleteMasterProduct()).toThrow(
        MethodNotAllowedException,
      );
    });

    it("deleteStoreProduct() throws MethodNotAllowedException (405)", () => {
      expect(() => controller.deleteStoreProduct()).toThrow(
        MethodNotAllowedException,
      );
    });

    it("deleteVariant() throws MethodNotAllowedException (405)", () => {
      expect(() => controller.deleteVariant()).toThrow(
        MethodNotAllowedException,
      );
    });

    it("no model method is called when delete handlers are invoked", () => {
      // Invoking the handlers always throws before any service call
      expect(() => controller.deleteMasterProduct()).toThrow();
      expect(() => controller.deleteStoreProduct()).toThrow();
      expect(() => controller.deleteVariant()).toThrow();

      // Confirm no model interaction occurred
      expect(masterProductModel.findById).not.toHaveBeenCalled();
      expect(storeProductModel.findById).not.toHaveBeenCalled();
      expect(variantModel.findById).not.toHaveBeenCalled();
      expect(masterProductModel.create).not.toHaveBeenCalled();
      expect(storeProductModel.create).not.toHaveBeenCalled();
      expect(variantModel.create).not.toHaveBeenCalled();
    });

    it("property: for any entity ID, DELETE still returns 405", () => {
      fc.assert(
        fc.property(
          fc.hexaString({ minLength: 24, maxLength: 24 }),
          (_id: string) => {
            // The delete handlers don't take id params (they unconditionally throw)
            expect(() => controller.deleteMasterProduct()).toThrow(
              MethodNotAllowedException,
            );
            expect(() => controller.deleteStoreProduct()).toThrow(
              MethodNotAllowedException,
            );
            expect(() => controller.deleteVariant()).toThrow(
              MethodNotAllowedException,
            );
          },
        ),
        { numRuns: 20 },
      );
    });
  });
});
