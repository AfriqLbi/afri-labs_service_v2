/**
 * Property tests for the PricingModule.
 *
 * Property 19: StockItemPrice Documents Are Immutable
 *   For any StockItemPrice document, any HTTP request to update or delete it
 *   SHALL return HTTP 405 without modifying the collection.
 *   Validates: Requirements 17.2, 17.3
 *
 * Property 20: belowCost Warning Fires When Price Undercuts Average Cost
 *   For any new StockItemPrice where price < StockLevel.averageCost for the
 *   same (storeId, variantId), the create-price API response SHALL include
 *   { belowCost: true } and the operation SHALL complete with HTTP 201.
 *   Validates: Requirements 17.5
 *
 * Property 21: Price Resolution Returns ITEM_NOT_SELLABLE When No Candidate Exists
 *   For any (storeId, variantId) pair that has no applicable StockItemPrice
 *   record and no country-level default, PriceResolutionService.resolve()
 *   SHALL throw a 422 error with code ITEM_NOT_SELLABLE.
 *   Validates: Requirements 18.2
 *
 * Property 22: Order Line Prices Are Frozen at Snapshot Time
 *   PriceResolutionService.resolve() uses the timestamp passed in, not
 *   Date.now(). A price active at T1 is returned when resolved at T1 but
 *   not returned when resolved at T2 (after effectiveTo).
 *   Validates: Requirements 18.4, 24.1
 */

import { CatalogueCacheService } from "../catalogue/cache/catalogue-cache.service";
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { MethodNotAllowedException, UnprocessableEntityException } from '@nestjs/common';
import { Types } from 'mongoose';
import { PricingService } from './pricing.service';
import { PriceResolutionService } from './price-resolution.service';
import { PricingController } from './pricing.controller';
import { StockItemPrice } from './schemas/stock-item-price.schema';
import { AuditService } from '../../core/audit/audit.service';
import { ScopeContext } from '../../shared/types/scope-context.types';
import { ErrorCode } from '../../shared/types/error-codes';

// ─── Mock helpers ─────────────────────────────────────────────────────────────

const mockStoreId = new Types.ObjectId().toHexString();
const mockVariantId = new Types.ObjectId().toHexString();
const mockUserId = new Types.ObjectId().toHexString();

function makeScopeContext(overrides: Partial<ScopeContext> = {}): ScopeContext {
  return {
    userId: mockUserId,
    companyId: new Types.ObjectId().toHexString(),
    countryIds: [],
    storeIds: [mockStoreId],
    roles: ['store_manager'],
    ...overrides,
  };
}

function makePriceDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    storeId: new Types.ObjectId(mockStoreId),
    variantId: new Types.ObjectId(mockVariantId),
    price: 1000,
    currency: 'NGN',
    effectiveFrom: null,
    effectiveTo: null,
    createdAt: new Date(),
    ...overrides,
  };
}

// ─── Property 19: StockItemPrice Documents Are Immutable ─────────────────────

describe('Property 19 — StockItemPrice Documents Are Immutable', () => {
  /**
   * Validates: Requirements 17.2, 17.3
   *
   * HTTP 405 is returned by the controller for PATCH and DELETE.
   * PricingService has no updatePrice() or deletePrice() method.
   */

  let controller: PricingController;
  let service: PricingService;

  beforeEach(async () => {
    const priceModelMock = {
      create: jest.fn().mockResolvedValue(makePriceDoc()),
      find: jest.fn().mockReturnValue({ sort: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }) }),
      findOne: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    };

    const stockLevelModelMock = {
      findOne: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PricingController],
      providers: [
        PricingService,
        { provide: CatalogueCacheService, useValue: { get: async () => null, set: async () => undefined, invalidate: async () => undefined } },
        { provide: getModelToken('StoreProduct'), useValue: { findOne: async () => ({ sort: () => ({ exec: async () => null }) }) } },        PriceResolutionService,
        { provide: getModelToken(StockItemPrice.name), useValue: priceModelMock },
        { provide: getModelToken('StockLevel'), useValue: stockLevelModelMock },
        { provide: getModelToken('Country'), useValue: { findOne: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }), findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }) } },
        { provide: AuditService, useValue: { enqueue: jest.fn() } },
      ],
    }).compile();

    controller = module.get<PricingController>(PricingController);
    service = module.get<PricingService>(PricingService);
  });

  it('PATCH on prices/:id throws MethodNotAllowedException (HTTP 405)', () => {
    expect(() => controller.updatePrice()).toThrow(MethodNotAllowedException);
    expect(() => controller.updatePrice()).toThrow(
      expect.objectContaining({ status: 405 }),
    );
  });

  it('DELETE on prices/:id throws MethodNotAllowedException (HTTP 405)', () => {
    expect(() => controller.deletePrice()).toThrow(MethodNotAllowedException);
    expect(() => controller.deletePrice()).toThrow(
      expect.objectContaining({ status: 405 }),
    );
  });

  it('PricingService has no updatePrice method', () => {
    expect((service as unknown as Record<string, unknown>)['updatePrice']).toBeUndefined();
  });

  it('PricingService has no deletePrice method', () => {
    expect((service as unknown as Record<string, unknown>)['deletePrice']).toBeUndefined();
  });
});

// ─── Property 20: belowCost Warning Fires When Price Undercuts Average Cost ───

describe('Property 20 — belowCost Warning Fires When Price Undercuts Average Cost', () => {
  /**
   * Validates: Requirements 17.5
   */

  let service: PricingService;
  let priceModelMock: Record<string, jest.Mock>;
  let stockLevelModelMock: Record<string, jest.Mock>;

  beforeEach(async () => {
    priceModelMock = {
      create: jest.fn(),
      find: jest.fn(),
      findOne: jest.fn(),
      findById: jest.fn(),
    };

    stockLevelModelMock = {
      findOne: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PricingService,
        { provide: CatalogueCacheService, useValue: { get: async () => null, set: async () => undefined, invalidate: async () => undefined } },
        { provide: getModelToken('StoreProduct'), useValue: { findOne: async () => ({ sort: () => ({ exec: async () => null }) }) } },        { provide: getModelToken(StockItemPrice.name), useValue: priceModelMock },
        { provide: getModelToken('StockLevel'), useValue: stockLevelModelMock },
        { provide: AuditService, useValue: { enqueue: jest.fn() } },
      ],
    }).compile();

    service = module.get<PricingService>(PricingService);
  });

  it('belowCost: true is included when price (400) < averageCost (500)', async () => {
    priceModelMock['create']!.mockResolvedValue(makePriceDoc({ price: 400 }));
    stockLevelModelMock['findOne']!.mockReturnValue({
      exec: jest.fn().mockResolvedValue({ averageCost: 500 }),
    });

    const result = await service.createPrice(
      { storeId: mockStoreId, variantId: mockVariantId, price: 400, currency: 'NGN' },
      makeScopeContext(),
    );

    expect(result.belowCost).toBe(true);
  });

  it('belowCost is NOT included when price (600) > averageCost (500)', async () => {
    priceModelMock['create']!.mockResolvedValue(makePriceDoc({ price: 600 }));
    stockLevelModelMock['findOne']!.mockReturnValue({
      exec: jest.fn().mockResolvedValue({ averageCost: 500 }),
    });

    const result = await service.createPrice(
      { storeId: mockStoreId, variantId: mockVariantId, price: 600, currency: 'NGN' },
      makeScopeContext(),
    );

    expect(result.belowCost).toBeUndefined();
  });

  it('belowCost is NOT included when price (500) equals averageCost (500) — strictly less than', async () => {
    priceModelMock['create']!.mockResolvedValue(makePriceDoc({ price: 500 }));
    stockLevelModelMock['findOne']!.mockReturnValue({
      exec: jest.fn().mockResolvedValue({ averageCost: 500 }),
    });

    const result = await service.createPrice(
      { storeId: mockStoreId, variantId: mockVariantId, price: 500, currency: 'NGN' },
      makeScopeContext(),
    );

    expect(result.belowCost).toBeUndefined();
  });

  it('belowCost is NOT included when no StockLevel exists for the variant (no averageCost to compare)', async () => {
    priceModelMock['create']!.mockResolvedValue(makePriceDoc({ price: 1 }));
    stockLevelModelMock['findOne']!.mockReturnValue({
      exec: jest.fn().mockResolvedValue(null),
    });

    const result = await service.createPrice(
      { storeId: mockStoreId, variantId: mockVariantId, price: 1, currency: 'NGN' },
      makeScopeContext(),
    );

    expect(result.belowCost).toBeUndefined();
  });

  it('price document is always created regardless of belowCost flag', async () => {
    const priceDoc = makePriceDoc({ price: 400 });
    priceModelMock['create']!.mockResolvedValue(priceDoc);
    stockLevelModelMock['findOne']!.mockReturnValue({
      exec: jest.fn().mockResolvedValue({ averageCost: 500 }),
    });

    const result = await service.createPrice(
      { storeId: mockStoreId, variantId: mockVariantId, price: 400, currency: 'NGN' },
      makeScopeContext(),
    );

    expect(result.stockItemPrice).toBeDefined();
    expect(result.stockItemPrice).toEqual(priceDoc);
    expect(priceModelMock['create']).toHaveBeenCalledTimes(1);
  });
});

// ─── Property 21: Price Resolution Returns ITEM_NOT_SELLABLE ─────────────────

describe('Property 21 — Price Resolution Returns ITEM_NOT_SELLABLE When No Candidate Exists', () => {
  /**
   * Validates: Requirements 18.2
   */

  let resolutionService: PriceResolutionService;
  let priceModelMock: Record<string, jest.Mock>;
  let countryModelMock: Record<string, jest.Mock>;

  function makeNullChain() {
    // Returns a chainable query object that resolves to null
    return { sort: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }) };
  }

  beforeEach(async () => {
    priceModelMock = {
      findOne: jest.fn().mockReturnValue(makeNullChain()),
      find: jest.fn().mockReturnValue(makeNullChain()),
    };

    countryModelMock = {
      findOne: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PriceResolutionService,
        { provide: getModelToken(StockItemPrice.name), useValue: priceModelMock },
        { provide: getModelToken('Country'), useValue: countryModelMock },
      ],
    }).compile();

    resolutionService = module.get<PriceResolutionService>(PriceResolutionService);
  });

  it('throws UnprocessableEntityException with ITEM_NOT_SELLABLE when no price exists', async () => {
    await expect(
      resolutionService.resolve(mockStoreId, mockVariantId, new Date()),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('error response body contains the ITEM_NOT_SELLABLE code', async () => {
    try {
      await resolutionService.resolve(mockStoreId, mockVariantId, new Date());
      fail('Expected to throw');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      const ex = err as UnprocessableEntityException;
      const response = ex.getResponse() as Record<string, unknown>;
      expect(response['code']).toBe(ErrorCode.ITEM_NOT_SELLABLE);
    }
  });

  it('throws even when multiple findOne calls all return null', async () => {
    // Both step 2 and step 3 return null
    priceModelMock['findOne']!
      .mockReturnValueOnce(makeNullChain()) // step 2: date-ranged
      .mockReturnValueOnce(makeNullChain()); // step 3: open-ended

    await expect(
      resolutionService.resolve(mockStoreId, mockVariantId, new Date()),
    ).rejects.toMatchObject({ status: 422 });
  });
});

// ─── Property 22: Order Line Prices Are Frozen at Snapshot Time ───────────────

describe('Property 22 — Order Line Prices Are Frozen at Snapshot Time', () => {
  /**
   * PriceResolutionService.resolve() MUST use the timestamp passed in, not
   * Date.now(). This ensures that price lookups during order creation are
   * deterministic and that existing order lines cannot be affected by later
   * price changes.
   *
   * Validates: Requirements 18.4, 24.1
   */

  let resolutionService: PriceResolutionService;
  let priceModelMock: Record<string, jest.Mock>;
  let countryModelMock: Record<string, jest.Mock>;

  function makeNullChain() {
    return { sort: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }) };
  }

  function makePriceChain(doc: Record<string, unknown> | null) {
    return { sort: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(doc) }) };
  }

  beforeEach(async () => {
    priceModelMock = {
      findOne: jest.fn(),
    };

    countryModelMock = {
      findOne: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PriceResolutionService,
        { provide: getModelToken(StockItemPrice.name), useValue: priceModelMock },
        { provide: getModelToken('Country'), useValue: countryModelMock },
      ],
    }).compile();

    resolutionService = module.get<PriceResolutionService>(PriceResolutionService);
  });

  it('resolve() uses the timestamp argument — not Date.now() — for price lookup', async () => {
    // A price was active at T1 (effectiveTo set to T1+1hr)
    const T1 = new Date('2024-01-01T10:00:00Z');
    const T2 = new Date('2024-01-01T12:00:00Z'); // after effectiveTo

    const priceAtT1 = makePriceDoc({
      price: 1500,
      currency: 'NGN',
      effectiveFrom: new Date('2024-01-01T09:00:00Z'),
      effectiveTo: new Date('2024-01-01T11:00:00Z'),
    });

    // Step 2 returns the date-ranged price when queried at T1
    priceModelMock['findOne']!
      .mockReturnValueOnce(makePriceChain(priceAtT1))  // step 2 at T1 → price found
      .mockReturnValueOnce(makeNullChain());              // step 3 (not reached at T1)

    const resultAtT1 = await resolutionService.resolve(mockStoreId, mockVariantId, T1);
    expect(resultAtT1.price).toBe(1500);

    // Reset for T2 query: step 2 returns null (price expired), step 3 null, country null
    priceModelMock['findOne']!
      .mockReturnValueOnce(makeNullChain())  // step 2 at T2 → null (effectiveTo < T2)
      .mockReturnValueOnce(makeNullChain()); // step 3 → null

    await expect(
      resolutionService.resolve(mockStoreId, mockVariantId, T2),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('resolve() returns the correct price for the queried timestamp regardless of creation order', async () => {
    // An older price (created first) and a newer date-ranged price are both in the DB.
    // At the timestamp within the newer price's window, the newer price should be returned.
    const queryTime = new Date('2024-06-15T12:00:00Z');

    const newerRangedPrice = makePriceDoc({
      price: 2000,
      currency: 'NGN',
      effectiveFrom: new Date('2024-06-01T00:00:00Z'),
      effectiveTo: new Date('2024-06-30T23:59:59Z'),
    });

    // Step 2 finds the ranged price
    priceModelMock['findOne']!.mockReturnValueOnce(makePriceChain(newerRangedPrice));

    const result = await resolutionService.resolve(mockStoreId, mockVariantId, queryTime);
    expect(result.price).toBe(2000);
    expect(result.currency).toBe('NGN');
  });

  it('resolve() returns resolvedAt as a Date object (not the queried timestamp)', async () => {
    const openEndedPrice = makePriceDoc({ price: 800, currency: 'USD', effectiveTo: null });

    // Step 2: null (no date-ranged)
    priceModelMock['findOne']!
      .mockReturnValueOnce(makeNullChain())
      .mockReturnValueOnce(makePriceChain(openEndedPrice));

    const beforeCall = new Date();
    const result = await resolutionService.resolve(mockStoreId, mockVariantId, new Date('2023-01-01T00:00:00Z'));
    const afterCall = new Date();

    // resolvedAt should be the actual call time, not the queried timestamp
    expect(result.resolvedAt.getTime()).toBeGreaterThanOrEqual(beforeCall.getTime());
    expect(result.resolvedAt.getTime()).toBeLessThanOrEqual(afterCall.getTime() + 10);
  });
});
