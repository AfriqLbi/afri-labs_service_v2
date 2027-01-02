import { Types } from 'mongoose';

import { ShippingEstimateController } from './shipping-estimate.controller';
import { ErrorCode } from '../../shared/types/error-codes';

// ─── Fixture factories ───────────────────────────────────────────────────────

function oid(): Types.ObjectId {
  return new Types.ObjectId();
}

function makeMethod(overrides: Record<string, unknown> = {}) {
  return {
    _id: oid(),
    name: 'Standard Delivery',
    type: 'own_rider',
    isActive: true,
    currency: 'NGN',
    sortOrder: 0,
    ...overrides,
  };
}

// ─── Mock model builders ─────────────────────────────────────────────────────
// The controller chains find().sort().limit().exec(), findOne().exec(),
// find().select().limit().exec() and findById().exec() depending on the model,
// so each mock exposes exactly the chain the controller uses on it.

function makeMethodModel(active: unknown[], scoped: unknown[], globalPickup: unknown) {
  const chain = (result: unknown[]) => ({
    sort: () => ({ limit: () => ({ exec: () => Promise.resolve(result) }) }),
  });
  return {
    find: (filter: Record<string, unknown>) =>
      chain(filter && Object.prototype.hasOwnProperty.call(filter, '_id') ? scoped : active),
    findOne: () => ({ exec: () => Promise.resolve(globalPickup) }),
  } as unknown as never;
}

function makeZoneModel(zones: unknown[]) {
  return {
    find: () => ({
      select: () => ({
        limit: () => ({ exec: () => Promise.resolve(zones) }),
      }),
    }),
  } as unknown as never;
}

function makeCartModel(cart: unknown) {
  return {
    findById: () => ({ exec: () => Promise.resolve(cart) }),
  } as unknown as never;
}

function makeVariantModel(variants: unknown[]) {
  return {
    find: () => ({
      select: () => ({ exec: () => Promise.resolve(variants) }),
    }),
  } as unknown as never;
}

function buildController(opts: {
  active?: unknown[];
  scoped?: unknown[];
  globalPickup?: unknown;
  zones?: unknown[];
  cart?: unknown;
  variants?: unknown[];
  calculateFee?: (...args: unknown[]) => Promise<number>;
}) {
  const calculateFee =
    opts.calculateFee ?? (() => Promise.resolve(12_500));
  const service = { calculateFee: jest.fn(calculateFee) } as unknown as {
    calculateFee: jest.Mock;
  };
  const controller = new ShippingEstimateController(
    service as never,
    makeMethodModel(
      opts.active ?? [],
      opts.scoped ?? [],
      opts.globalPickup ?? null,
    ),
    makeZoneModel(opts.zones ?? []),
    makeCartModel(opts.cart ?? null),
    makeVariantModel(opts.variants ?? []),
  );
  return { controller, service };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('ShippingEstimateController.estimate', () => {
  it('resolves PICKUP currency from a pickup method serving the request country', async () => {
    const scopedPickup = makeMethod({ type: 'store_pickup', currency: 'GBP' });
    const { controller } = buildController({
      scoped: [scopedPickup],
      globalPickup: makeMethod({ type: 'store_pickup', currency: 'NGN' }),
      zones: [{ deliveryMethodId: scopedPickup._id }],
    });

    const res = await controller.estimate({
      pickup: true,
      address: { country: 'GB' },
    });

    expect(res.type).toBe('PICKUP');
    expect(res.currency).toBe('GBP');
  });

  it('falls back to a global pickup method currency when no zone matches', async () => {
    const { controller } = buildController({
      globalPickup: makeMethod({ type: 'store_pickup', currency: 'USD' }),
      zones: [],
    });

    const res = await controller.estimate({
      pickup: true,
      address: { country: 'GB' },
    });

    expect(res.type).toBe('PICKUP');
    expect(res.currency).toBe('USD');
  });

  it('derives weight from cart variant records over the client figure', async () => {
    const variantA = oid();
    const variantB = oid();
    const method = makeMethod({ currency: 'GBP', name: 'UK Courier' });
    const { controller, service } = buildController({
      active: [method],
      cart: {
        _id: oid(),
        items: [
          { variantId: variantA, qty: 2 },
          { variantId: variantB, qty: 1 },
        ],
      },
      variants: [
        { _id: variantA, weightGrams: 500 },
        { _id: variantB, weightGrams: null },
      ],
    });

    const res = await controller.estimate({
      address: { country: 'GB', state: 'London' },
      cartId: new Types.ObjectId().toHexString(),
      weightGrams: 0,
      orderValue: 2500,
    });

    // 2 × 500 g + 1 × 0 g — server-side, not the client's zero.
    expect(service.calculateFee).toHaveBeenCalledWith(
      String(method._id),
      { countryCode: 'GB', region: 'London', postalCode: '' },
      1000,
      2500,
    );
    expect(res).toMatchObject({
      type: 'CALCULATED',
      fee: 12_500,
      currency: 'GBP',
      methodName: 'UK Courier',
      chargeableWeightGrams: 1000,
    });
  });

  it('uses the client weight when no cart resolves', async () => {
    const method = makeMethod();
    const { controller, service } = buildController({
      active: [method],
    });

    await controller.estimate({
      address: { country: 'NG' },
      weightGrams: 700,
    });

    expect(service.calculateFee).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ countryCode: 'NG' }),
      700,
      0,
    );
  });

  it('falls back to the client weight for an invalid cartId', async () => {
    const method = makeMethod();
    const { controller, service } = buildController({
      active: [method],
      cart: { _id: oid(), items: [{ variantId: oid(), qty: 3 }] },
      variants: [{ _id: oid(), weightGrams: 900 }],
    });

    await controller.estimate({
      address: { country: 'NG' },
      cartId: 'not-an-objectid',
      weightGrams: 250,
    });

    expect(service.calculateFee).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      250,
      0,
    );
  });

  it('returns QUOTE_REQUIRED when every active method misses its zones', async () => {
    const zoneMiss = { response: { code: ErrorCode.NO_DELIVERY_ZONE_MATCH } };
    const { controller } = buildController({
      active: [makeMethod(), makeMethod()],
      calculateFee: () => Promise.reject(zoneMiss),
    });

    const res = await controller.estimate({ address: { country: 'NG' } });

    expect(res.type).toBe('QUOTE_REQUIRED');
  });

  it('returns NO_ZONE when no active delivery methods exist', async () => {
    const { controller } = buildController({ active: [] });

    const res = await controller.estimate({ address: { country: 'NG' } });

    expect(res.type).toBe('NO_ZONE');
  });

  it('returns QUOTE_REQUIRED when no country is supplied', async () => {
    const { controller } = buildController({ active: [makeMethod()] });

    const res = await controller.estimate({ address: {} });

    expect(res.type).toBe('QUOTE_REQUIRED');
  });

  it('propagates non-zone calculateFee failures', async () => {
    const { controller } = buildController({
      active: [makeMethod()],
      calculateFee: () => Promise.reject(new Error('boom')),
    });

    await expect(
      controller.estimate({ address: { country: 'NG' } }),
    ).rejects.toThrow('boom');
  });
});
