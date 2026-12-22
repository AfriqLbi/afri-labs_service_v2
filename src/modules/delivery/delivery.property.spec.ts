/**
 * Property Tests — DeliveryModule
 *
 * Property 5: Delivery Fee Calculation Returns a Non-Negative Integer
 * **Validates: Requirements 6.3**
 *
 * For any valid combination of delivery method, matching zone, weight in grams
 * (non-negative integer), and order value in minor units (non-negative
 * integer), DeliveryService.calculateFee() SHALL return a non-negative integer.
 *
 * Property 6: Free Delivery Threshold Zeroes the Fee
 * **Validates: Requirements 6.4**
 *
 * For any DeliveryMethod with a non-null freeDeliveryThresholdMinorUnits and
 * any orderValueMinorUnits >= threshold, DeliveryService.calculateFee() SHALL
 * return exactly 0, regardless of the matched zone's fee rule.
 */

import 'reflect-metadata';
import fc from 'fast-check';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';

import { DeliveryService } from './delivery.service';
import { DeliveryMethod } from './schemas/delivery-method.schema';
import { DeliveryZone } from './schemas/delivery-zone.schema';
import { DeliveryAddressDto } from './dto/calculate-fee.dto';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function oid(): Types.ObjectId {
  return new Types.ObjectId();
}

/** Build a minimal active DeliveryMethod document stub. */
function makeMethod(opts: {
  freeDeliveryThresholdMinorUnits: number | null;
}) {
  return {
    _id: oid(),
    countryId: oid(),
    companyId: oid(),
    name: 'Standard Delivery',
    type: 'courier' as const,
    carrier: 'DHL',
    estimatedDays: { min: 1, max: 3 },
    isActive: true,
    freeDeliveryThresholdMinorUnits: opts.freeDeliveryThresholdMinorUnits,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

/** Build a DeliveryZone document stub that always matches 'NG' as country_code. */
function makeZone(feeRule: {
  type: 'flat' | 'weight_based' | 'value_based';
  flatFee?: number | null;
  perKgFee?: number | null;
  percentOfValue?: number | null;
}) {
  return {
    _id: oid(),
    deliveryMethodId: oid(),
    countryId: oid(),
    name: 'Nigeria',
    matchType: 'country_code' as const,
    matchValues: ['NG'],
    feeRule: {
      type: feeRule.type,
      flatFee: feeRule.flatFee ?? null,
      perKgFee: feeRule.perKgFee ?? null,
      percentOfValue: feeRule.percentOfValue ?? null,
    },
    sortOrder: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

/** Delivery address that matches the 'NG' zone in makeZone(). */
const NG_ADDRESS: DeliveryAddressDto = { countryCode: 'NG' };

/** Build a TestingModule and return a ready DeliveryService. */
async function buildService(opts: {
  method: ReturnType<typeof makeMethod>;
  zones: ReturnType<typeof makeZone>[];
}): Promise<DeliveryService> {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      DeliveryService,
      {
        provide: getModelToken(DeliveryMethod.name),
        useValue: {
          findById: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(opts.method),
          }),
        },
      },
      {
        provide: getModelToken(DeliveryZone.name),
        useValue: {
          find: jest.fn().mockReturnValue({
            sort: jest.fn().mockReturnValue({
              exec: jest.fn().mockResolvedValue(opts.zones),
            }),
          }),
        },
      },
    ],
  }).compile();

  return module.get<DeliveryService>(DeliveryService);
}

// ─── Generators ───────────────────────────────────────────────────────────────

/** Non-negative integer weight in grams (0 g .. 100 kg). */
const weightGramsArb = fc.integer({ min: 0, max: 100_000 });

/** Non-negative integer order value in minor units (0 .. 10,000,000). */
const orderValueArb = fc.integer({ min: 0, max: 10_000_000 });

/** Arbitrary flat fee in minor units (0 .. 500,000). */
const flatFeeArb = fc.integer({ min: 0, max: 500_000 });

/** Arbitrary per-kg fee in minor units (0 .. 50,000). */
const perKgFeeArb = fc.integer({ min: 0, max: 50_000 });

/**
 * Arbitrary percentOfValue in basis points (0 .. 10,000 = 0%..100%).
 * Capped at 10,000 so the computed fee stays within the int32 range for any
 * order value up to 10,000,000.
 */
const percentOfValueArb = fc.integer({ min: 0, max: 10_000 });

/** Arbitrary free-delivery threshold (1 .. 10,000,000 minor units). */
const thresholdArb = fc.integer({ min: 1, max: 10_000_000 });

// ─── Property 5 ──────────────────────────────────────────────────────────────

describe(
  'Property 5: calculateFee returns a non-negative integer for any valid ' +
    'method + matching zone — Validates: Requirements 6.3',
  () => {
    it(
      'property: flat fee rule — result is always a non-negative integer ' +
        'for any weightGrams and orderValueMinorUnits',
      async () => {
        await fc.assert(
          fc.asyncProperty(
            weightGramsArb,
            orderValueArb,
            flatFeeArb,
            async (weightGrams, orderValue, flatFee) => {
              const method = makeMethod({
                freeDeliveryThresholdMinorUnits: null,
              });
              const zone = makeZone({ type: 'flat', flatFee });
              const methodId = method._id.toHexString();

              const svc = await buildService({ method, zones: [zone] });
              const fee = await svc.calculateFee(
                methodId,
                NG_ADDRESS,
                weightGrams,
                orderValue,
              );

              return Number.isInteger(fee) && fee >= 0;
            },
          ),
          { numRuns: 100 },
        );
      },
    );

    it(
      'property: weight_based fee rule — result is always a non-negative integer ' +
        'for any weightGrams and orderValueMinorUnits',
      async () => {
        await fc.assert(
          fc.asyncProperty(
            weightGramsArb,
            orderValueArb,
            perKgFeeArb,
            async (weightGrams, orderValue, perKgFee) => {
              const method = makeMethod({
                freeDeliveryThresholdMinorUnits: null,
              });
              const zone = makeZone({ type: 'weight_based', perKgFee });
              const methodId = method._id.toHexString();

              const svc = await buildService({ method, zones: [zone] });
              const fee = await svc.calculateFee(
                methodId,
                NG_ADDRESS,
                weightGrams,
                orderValue,
              );

              return Number.isInteger(fee) && fee >= 0;
            },
          ),
          { numRuns: 100 },
        );
      },
    );

    it(
      'property: value_based fee rule — result is always a non-negative integer ' +
        'for any weightGrams and orderValueMinorUnits',
      async () => {
        await fc.assert(
          fc.asyncProperty(
            weightGramsArb,
            orderValueArb,
            percentOfValueArb,
            async (weightGrams, orderValue, percentOfValue) => {
              const method = makeMethod({
                freeDeliveryThresholdMinorUnits: null,
              });
              const zone = makeZone({ type: 'value_based', percentOfValue });
              const methodId = method._id.toHexString();

              const svc = await buildService({ method, zones: [zone] });
              const fee = await svc.calculateFee(
                methodId,
                NG_ADDRESS,
                weightGrams,
                orderValue,
              );

              return Number.isInteger(fee) && fee >= 0;
            },
          ),
          { numRuns: 100 },
        );
      },
    );
  },
);

// ─── Property 6 ──────────────────────────────────────────────────────────────

describe(
  'Property 6: free-delivery threshold always returns exactly 0 — ' +
    'Validates: Requirements 6.4',
  () => {
    it(
      'property: flat fee rule — fee is 0 when orderValueMinorUnits >= threshold',
      async () => {
        await fc.assert(
          fc.asyncProperty(
            thresholdArb,
            weightGramsArb,
            flatFeeArb,
            async (threshold, weightGrams, flatFee) => {
              // Pick an order value that is at or above the threshold.
              const orderValue = threshold + fc.sample(fc.integer({ min: 0, max: 1_000_000 }), 1)[0];

              const method = makeMethod({
                freeDeliveryThresholdMinorUnits: threshold,
              });
              // The zone has a non-zero flat fee — but should be bypassed.
              const zone = makeZone({ type: 'flat', flatFee: flatFee > 0 ? flatFee : 100 });
              const methodId = method._id.toHexString();

              const svc = await buildService({ method, zones: [zone] });
              const fee = await svc.calculateFee(
                methodId,
                NG_ADDRESS,
                weightGrams,
                orderValue,
              );

              return fee === 0;
            },
          ),
          { numRuns: 100 },
        );
      },
    );

    it(
      'property: weight_based fee rule — fee is 0 when orderValueMinorUnits >= threshold',
      async () => {
        await fc.assert(
          fc.asyncProperty(
            thresholdArb,
            weightGramsArb,
            perKgFeeArb,
            async (threshold, weightGrams, perKgFee) => {
              const orderValue = threshold + fc.sample(fc.integer({ min: 0, max: 1_000_000 }), 1)[0];

              const method = makeMethod({
                freeDeliveryThresholdMinorUnits: threshold,
              });
              const zone = makeZone({ type: 'weight_based', perKgFee: perKgFee > 0 ? perKgFee : 100 });
              const methodId = method._id.toHexString();

              const svc = await buildService({ method, zones: [zone] });
              const fee = await svc.calculateFee(
                methodId,
                NG_ADDRESS,
                weightGrams,
                orderValue,
              );

              return fee === 0;
            },
          ),
          { numRuns: 100 },
        );
      },
    );

    it(
      'property: value_based fee rule — fee is 0 when orderValueMinorUnits >= threshold',
      async () => {
        await fc.assert(
          fc.asyncProperty(
            thresholdArb,
            weightGramsArb,
            percentOfValueArb,
            async (threshold, weightGrams, percentOfValue) => {
              const orderValue = threshold + fc.sample(fc.integer({ min: 0, max: 1_000_000 }), 1)[0];

              const method = makeMethod({
                freeDeliveryThresholdMinorUnits: threshold,
              });
              const zone = makeZone({
                type: 'value_based',
                percentOfValue: percentOfValue > 0 ? percentOfValue : 500,
              });
              const methodId = method._id.toHexString();

              const svc = await buildService({ method, zones: [zone] });
              const fee = await svc.calculateFee(
                methodId,
                NG_ADDRESS,
                weightGrams,
                orderValue,
              );

              return fee === 0;
            },
          ),
          { numRuns: 100 },
        );
      },
    );

    it(
      'property: fee is 0 at the exact threshold boundary (orderValue === threshold)',
      async () => {
        await fc.assert(
          fc.asyncProperty(
            thresholdArb,
            weightGramsArb,
            flatFeeArb,
            async (threshold, weightGrams, flatFee) => {
              const method = makeMethod({
                freeDeliveryThresholdMinorUnits: threshold,
              });
              const zone = makeZone({ type: 'flat', flatFee: flatFee > 0 ? flatFee : 100 });
              const methodId = method._id.toHexString();

              const svc = await buildService({ method, zones: [zone] });
              // Exactly at the threshold
              const fee = await svc.calculateFee(
                methodId,
                NG_ADDRESS,
                weightGrams,
                threshold, // orderValue === threshold
              );

              return fee === 0;
            },
          ),
          { numRuns: 100 },
        );
      },
    );
  },
);
