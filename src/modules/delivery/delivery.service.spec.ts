import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import {
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { DeliveryService } from './delivery.service';
import { DeliveryMethod } from './schemas/delivery-method.schema';
import { DeliveryZone } from './schemas/delivery-zone.schema';
import { ErrorCode } from '../../shared/types/error-codes';
import { DeliveryAddressDto } from './dto/calculate-fee.dto';

// ─── Helper factories ──────────────────────────────────────────────────────────

function oid(): string {
  return new Types.ObjectId().toHexString();
}

function ngAddress(): DeliveryAddressDto {
  return { countryCode: 'NG', region: 'Lagos', postalCode: '100001' };
}

function makeMethod(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    name: 'Standard Delivery',
    type: 'own_rider',
    isActive: true,
    freeDeliveryThresholdMinorUnits: null,
    estimatedDays: { min: 1, max: 3 },
    carrier: null,
    ...overrides,
  };
}

function makeZone(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    deliveryMethodId: new Types.ObjectId(),
    countryId: new Types.ObjectId(),
    name: 'Nigeria',
    matchType: 'country_code',
    matchValues: ['NG'],
    sortOrder: 0,
    feeRule: { type: 'flat', flatFee: 50000, perKgFee: null, percentOfValue: null },
    ...overrides,
  };
}

// ─── Mock model factories ──────────────────────────────────────────────────────

function makeMethodModel(result: unknown) {
  return {
    findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(result) }),
    find: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
  };
}

function makeZoneModel(results: unknown[]) {
  const sortMock = { exec: jest.fn().mockResolvedValue(results) };
  return {
    find: jest.fn().mockReturnValue({ sort: jest.fn().mockReturnValue(sortMock) }),
    findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
  };
}

async function buildService(
  method: unknown,
  zones: unknown[] = [],
): Promise<DeliveryService> {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      DeliveryService,
      { provide: getModelToken(DeliveryMethod.name), useValue: makeMethodModel(method) },
      { provide: getModelToken(DeliveryZone.name), useValue: makeZoneModel(zones) },
    ],
  }).compile();

  return module.get<DeliveryService>(DeliveryService);
}

// ─── Tests ─────────────────────────────────────────────────────────────────────

describe('DeliveryService.calculateFee', () => {
  const methodId = oid();

  // ── Not-found and inactive method ────────────────────────────────────────

  it('throws NOT_FOUND when the delivery method does not exist', async () => {
    const svc = await buildService(null);

    await expect(svc.calculateFee(methodId, ngAddress(), 500, 10000)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('throws HTTP 422 when the delivery method is inactive', async () => {
    const method = makeMethod({ isActive: false });
    const svc = await buildService(method);

    await expect(svc.calculateFee(methodId, ngAddress(), 500, 10000)).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  // ── Free-delivery threshold (Requirement 6.4) ─────────────────────────────

  it('returns 0 when orderValue meets the free-delivery threshold', async () => {
    const method = makeMethod({ freeDeliveryThresholdMinorUnits: 100000 });
    const svc = await buildService(method);

    const fee = await svc.calculateFee(methodId, ngAddress(), 1000, 100000);

    expect(fee).toBe(0);
  });

  it('returns 0 when orderValue exceeds the free-delivery threshold', async () => {
    const method = makeMethod({ freeDeliveryThresholdMinorUnits: 50000 });
    const svc = await buildService(method);

    const fee = await svc.calculateFee(methodId, ngAddress(), 500, 200000);

    expect(fee).toBe(0);
  });

  it('does NOT apply free threshold when orderValue is below threshold', async () => {
    const method = makeMethod({ freeDeliveryThresholdMinorUnits: 100000 });
    const flatZone = makeZone({ feeRule: { type: 'flat', flatFee: 50000, perKgFee: null, percentOfValue: null } });
    const svc = await buildService(method, [flatZone]);

    const fee = await svc.calculateFee(methodId, ngAddress(), 500, 99999);

    expect(fee).toBe(50000);
  });

  // ── Flat fee rule ──────────────────────────────────────────────────────────

  it('returns flat fee for a matching country_code zone', async () => {
    const method = makeMethod();
    const zone = makeZone({
      matchType: 'country_code',
      matchValues: ['NG'],
      feeRule: { type: 'flat', flatFee: 70000, perKgFee: null, percentOfValue: null },
    });
    const svc = await buildService(method, [zone]);

    const fee = await svc.calculateFee(methodId, ngAddress(), 0, 0);

    expect(fee).toBe(70000);
  });

  it('country_code matching is case-insensitive', async () => {
    const method = makeMethod();
    const zone = makeZone({
      matchType: 'country_code',
      matchValues: ['ng'],
      feeRule: { type: 'flat', flatFee: 70000, perKgFee: null, percentOfValue: null },
    });
    const svc = await buildService(method, [zone]);
    const address: DeliveryAddressDto = { countryCode: 'NG' };

    const fee = await svc.calculateFee(methodId, address, 0, 0);

    expect(fee).toBe(70000);
  });

  // ── Weight-based fee rule ──────────────────────────────────────────────────

  it('computes weight-based fee: ceil(grams / 1000) * perKgFee', async () => {
    const method = makeMethod();
    const zone = makeZone({
      matchType: 'country_code',
      matchValues: ['NG'],
      feeRule: { type: 'weight_based', flatFee: null, perKgFee: 10000, percentOfValue: null },
    });
    const svc = await buildService(method, [zone]);

    // 1500g → ceil(1500/1000) = 2 kg → 2 * 10000 = 20000
    const fee = await svc.calculateFee(methodId, ngAddress(), 1500, 0);

    expect(fee).toBe(20000);
  });

  it('rounds weight up to the next kg (ceil)', async () => {
    const method = makeMethod();
    const zone = makeZone({
      matchType: 'country_code',
      matchValues: ['NG'],
      feeRule: { type: 'weight_based', flatFee: null, perKgFee: 10000, percentOfValue: null },
    });
    const svc = await buildService(method, [zone]);

    // 1001g → ceil(1001/1000) = 2 kg → 2 * 10000 = 20000
    const fee = await svc.calculateFee(methodId, ngAddress(), 1001, 0);

    expect(fee).toBe(20000);
  });

  it('charges exactly 1 kg for weight <= 1000g', async () => {
    const method = makeMethod();
    const zone = makeZone({
      matchType: 'country_code',
      matchValues: ['NG'],
      feeRule: { type: 'weight_based', flatFee: null, perKgFee: 10000, percentOfValue: null },
    });
    const svc = await buildService(method, [zone]);

    // 1000g → ceil(1000/1000) = 1 kg → 1 * 10000 = 10000
    const fee = await svc.calculateFee(methodId, ngAddress(), 1000, 0);

    expect(fee).toBe(10000);
  });

  // ── Value-based fee rule ───────────────────────────────────────────────────

  it('computes value-based fee: round(orderValue * basisPoints / 10000)', async () => {
    const method = makeMethod();
    const zone = makeZone({
      matchType: 'country_code',
      matchValues: ['NG'],
      feeRule: { type: 'value_based', flatFee: null, perKgFee: null, percentOfValue: 500 }, // 5%
    });
    const svc = await buildService(method, [zone]);

    // 500 basis points = 5% of 200000 = 10000
    const fee = await svc.calculateFee(methodId, ngAddress(), 0, 200000);

    expect(fee).toBe(10000);
  });

  it('rounds value-based fee to the nearest integer', async () => {
    const method = makeMethod();
    const zone = makeZone({
      matchType: 'country_code',
      matchValues: ['NG'],
      feeRule: { type: 'value_based', flatFee: null, perKgFee: null, percentOfValue: 100 }, // 1%
    });
    const svc = await buildService(method, [zone]);

    // 1% of 101 = 1.01 → rounds to 1
    const fee = await svc.calculateFee(methodId, ngAddress(), 0, 101);

    expect(fee).toBe(1);
  });

  // ── Region matching ────────────────────────────────────────────────────────

  it('matches a region zone (case-insensitive)', async () => {
    const method = makeMethod();
    const zone = makeZone({
      matchType: 'region',
      matchValues: ['Lagos'],
      feeRule: { type: 'flat', flatFee: 30000, perKgFee: null, percentOfValue: null },
    });
    const svc = await buildService(method, [zone]);
    const address: DeliveryAddressDto = { region: 'lagos' };

    const fee = await svc.calculateFee(methodId, address, 0, 0);

    expect(fee).toBe(30000);
  });

  // ── Postal prefix matching ─────────────────────────────────────────────────

  it('matches a postal_prefix zone when postal code starts with prefix', async () => {
    const method = makeMethod();
    const zone = makeZone({
      matchType: 'postal_prefix',
      matchValues: ['100'],
      feeRule: { type: 'flat', flatFee: 25000, perKgFee: null, percentOfValue: null },
    });
    const svc = await buildService(method, [zone]);
    const address: DeliveryAddressDto = { postalCode: '100001' };

    const fee = await svc.calculateFee(methodId, address, 0, 0);

    expect(fee).toBe(25000);
  });

  it('does not match a postal_prefix zone when postal code does not start with prefix', async () => {
    const method = makeMethod();
    const zone = makeZone({
      matchType: 'postal_prefix',
      matchValues: ['200'],
      feeRule: { type: 'flat', flatFee: 25000, perKgFee: null, percentOfValue: null },
    });
    const svc = await buildService(method, [zone]);
    const address: DeliveryAddressDto = { postalCode: '100001' };

    await expect(svc.calculateFee(methodId, address, 0, 0)).rejects.toMatchObject({
      response: { code: ErrorCode.NO_DELIVERY_ZONE_MATCH },
    });
  });

  // ── First-match semantics (sortOrder) ──────────────────────────────────────

  it('picks the first matching zone by sortOrder even if later zones also match', async () => {
    const method = makeMethod();
    // Both zones match 'NG'; sortOrder 0 should win.
    const zone0 = makeZone({
      sortOrder: 0,
      matchType: 'country_code',
      matchValues: ['NG'],
      feeRule: { type: 'flat', flatFee: 10000, perKgFee: null, percentOfValue: null },
    });
    const zone1 = makeZone({
      sortOrder: 1,
      matchType: 'country_code',
      matchValues: ['NG'],
      feeRule: { type: 'flat', flatFee: 99999, perKgFee: null, percentOfValue: null },
    });
    const svc = await buildService(method, [zone0, zone1]);

    const fee = await svc.calculateFee(methodId, ngAddress(), 0, 0);

    expect(fee).toBe(10000);
  });

  it('falls through to the next zone when the first does not match', async () => {
    const method = makeMethod();
    const zone0 = makeZone({
      sortOrder: 0,
      matchType: 'country_code',
      matchValues: ['GH'], // Ghana — no match
      feeRule: { type: 'flat', flatFee: 5000, perKgFee: null, percentOfValue: null },
    });
    const zone1 = makeZone({
      sortOrder: 1,
      matchType: 'country_code',
      matchValues: ['NG'], // Nigeria — match
      feeRule: { type: 'flat', flatFee: 50000, perKgFee: null, percentOfValue: null },
    });
    const svc = await buildService(method, [zone0, zone1]);

    const fee = await svc.calculateFee(methodId, ngAddress(), 0, 0);

    expect(fee).toBe(50000);
  });

  // ── No matching zone (Requirement 6.5) ────────────────────────────────────

  it('throws NO_DELIVERY_ZONE_MATCH when no zone matches the address', async () => {
    const method = makeMethod();
    const zone = makeZone({
      matchType: 'country_code',
      matchValues: ['GH'], // Ghana — no match for NG address
      feeRule: { type: 'flat', flatFee: 5000, perKgFee: null, percentOfValue: null },
    });
    const svc = await buildService(method, [zone]);

    await expect(svc.calculateFee(methodId, ngAddress(), 0, 0)).rejects.toThrow(
      UnprocessableEntityException,
    );

    await expect(svc.calculateFee(methodId, ngAddress(), 0, 0)).rejects.toMatchObject({
      response: { code: ErrorCode.NO_DELIVERY_ZONE_MATCH },
    });
  });

  it('throws NO_DELIVERY_ZONE_MATCH when the zone list is empty', async () => {
    const method = makeMethod();
    const svc = await buildService(method, []);

    await expect(svc.calculateFee(methodId, ngAddress(), 500, 10000)).rejects.toMatchObject({
      response: { code: ErrorCode.NO_DELIVERY_ZONE_MATCH },
    });
  });

  // ── Fee is always non-negative ─────────────────────────────────────────────

  it('returns 0 (not negative) when flatFee is explicitly 0', async () => {
    const method = makeMethod();
    const zone = makeZone({
      matchType: 'country_code',
      matchValues: ['NG'],
      feeRule: { type: 'flat', flatFee: 0, perKgFee: null, percentOfValue: null },
    });
    const svc = await buildService(method, [zone]);

    const fee = await svc.calculateFee(methodId, ngAddress(), 0, 0);

    expect(fee).toBeGreaterThanOrEqual(0);
    expect(fee).toBe(0);
  });
});
