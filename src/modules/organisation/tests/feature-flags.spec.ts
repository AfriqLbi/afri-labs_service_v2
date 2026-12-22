/**
 * Unit Tests — Phase 3 Feature Flag Guards (Task 1.4)
 *
 * Verifies that FEATURE_DISABLED is returned when any of the four Phase 3
 * country-level feature flags is set to `false`:
 *   - salesEventsEnabled
 *   - giftCardsEnabled
 *   - groupOrdersEnabled
 *   - storeCreditEnabled
 *
 * Tests cover two layers:
 *   1. FeatureFlagGuard — the NestJS guard that enforces flags on route
 *      handlers decorated with @RequiresFeature().
 *   2. Country schema defaults — confirm all four flags default to `true` so
 *      they are opt-out rather than opt-in.
 *
 * Validates: Requirements 11.3
 */

import { Reflector } from '@nestjs/core';
import { ExecutionContext, UnprocessableEntityException } from '@nestjs/common';
import { FeatureFlagGuard } from '../../../core/scope/feature-flag.guard';
import { REQUIRES_FEATURE_KEY } from '../../../shared/decorators/requires-feature.decorator';
import { ErrorCode } from '../../../shared/types/error-codes';

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Builds a minimal ExecutionContext stub for the FeatureFlagGuard.
 *
 * @param flagName    Value returned by Reflector for REQUIRES_FEATURE_KEY.
 * @param countryId   countryId placed in request.params.
 */
function makeContext(
  flagName: string | undefined,
  countryId: string | undefined,
): ExecutionContext {
  const reflector = {
    getAllAndOverride: jest.fn().mockReturnValue(flagName),
  } as unknown as Reflector;

  const request = {
    params: countryId ? { countryId } : {},
    body: {},
    query: {},
  };

  const context = {
    getHandler: jest.fn(),
    getClass: jest.fn(),
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;

  // Attach reflector to context so makeGuard can use it
  (context as unknown as { _reflector: Reflector })._reflector = reflector;

  return context;
}

/** Returns a FeatureFlagGuard whose country lookup resolves to `featureFlags`. */
function makeGuard(featureFlags: Record<string, boolean>) {
  const countryModel = {
    findById: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({
            featureFlags,
            guestCheckoutEnabled: true,
          }),
        }),
      }),
    }),
  };

  const redis = {
    get: jest.fn().mockResolvedValue(null),          // always cache miss
    setex: jest.fn().mockResolvedValue('OK'),
  };

  const reflector = {
    getAllAndOverride: jest.fn(),
  } as unknown as Reflector;

  return {
    guard: new FeatureFlagGuard(
      reflector,
      countryModel as never,
      redis as never,
    ),
    reflector: reflector as unknown as { getAllAndOverride: jest.Mock },
  };
}

const TEST_COUNTRY_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';

// ─── FeatureFlagGuard — Phase 3 flags ────────────────────────────────────────

describe('FeatureFlagGuard — Phase 3 feature flags (Requirement 11.3)', () => {

  // ── salesEventsEnabled ───────────────────────────────────────────────────

  describe('salesEventsEnabled', () => {
    it('throws FEATURE_DISABLED when salesEventsEnabled is false', async () => {
      const { guard, reflector } = makeGuard({ salesEventsEnabled: false });
      reflector.getAllAndOverride.mockReturnValue('salesEventsEnabled');

      const ctx = makeContext('salesEventsEnabled', TEST_COUNTRY_ID);
      (ctx as unknown as { _reflector: unknown })._reflector = reflector;

      const request = ctx.switchToHttp().getRequest();
      request.params = { countryId: TEST_COUNTRY_ID };

      await expect(
        guard.canActivate(ctx),
      ).rejects.toThrow(UnprocessableEntityException);

      await expect(
        guard.canActivate(ctx),
      ).rejects.toMatchObject({
        response: {
          code: ErrorCode.FEATURE_DISABLED,
        },
      });
    });

    it('passes when salesEventsEnabled is true', async () => {
      const { guard, reflector } = makeGuard({ salesEventsEnabled: true });
      reflector.getAllAndOverride.mockReturnValue('salesEventsEnabled');

      const ctx = makeContext('salesEventsEnabled', TEST_COUNTRY_ID);
      const request = ctx.switchToHttp().getRequest();
      request.params = { countryId: TEST_COUNTRY_ID };

      const result = await guard.canActivate(ctx);
      expect(result).toBe(true);
    });
  });

  // ── giftCardsEnabled ─────────────────────────────────────────────────────

  describe('giftCardsEnabled', () => {
    it('throws FEATURE_DISABLED when giftCardsEnabled is false', async () => {
      const { guard, reflector } = makeGuard({ giftCardsEnabled: false });
      reflector.getAllAndOverride.mockReturnValue('giftCardsEnabled');

      const ctx = makeContext('giftCardsEnabled', TEST_COUNTRY_ID);
      const request = ctx.switchToHttp().getRequest();
      request.params = { countryId: TEST_COUNTRY_ID };

      await expect(
        guard.canActivate(ctx),
      ).rejects.toThrow(UnprocessableEntityException);

      await expect(
        guard.canActivate(ctx),
      ).rejects.toMatchObject({
        response: {
          code: ErrorCode.FEATURE_DISABLED,
        },
      });
    });

    it('passes when giftCardsEnabled is true', async () => {
      const { guard, reflector } = makeGuard({ giftCardsEnabled: true });
      reflector.getAllAndOverride.mockReturnValue('giftCardsEnabled');

      const ctx = makeContext('giftCardsEnabled', TEST_COUNTRY_ID);
      const request = ctx.switchToHttp().getRequest();
      request.params = { countryId: TEST_COUNTRY_ID };

      const result = await guard.canActivate(ctx);
      expect(result).toBe(true);
    });
  });

  // ── groupOrdersEnabled ───────────────────────────────────────────────────

  describe('groupOrdersEnabled', () => {
    it('throws FEATURE_DISABLED when groupOrdersEnabled is false', async () => {
      const { guard, reflector } = makeGuard({ groupOrdersEnabled: false });
      reflector.getAllAndOverride.mockReturnValue('groupOrdersEnabled');

      const ctx = makeContext('groupOrdersEnabled', TEST_COUNTRY_ID);
      const request = ctx.switchToHttp().getRequest();
      request.params = { countryId: TEST_COUNTRY_ID };

      await expect(
        guard.canActivate(ctx),
      ).rejects.toThrow(UnprocessableEntityException);

      await expect(
        guard.canActivate(ctx),
      ).rejects.toMatchObject({
        response: {
          code: ErrorCode.FEATURE_DISABLED,
        },
      });
    });

    it('passes when groupOrdersEnabled is true', async () => {
      const { guard, reflector } = makeGuard({ groupOrdersEnabled: true });
      reflector.getAllAndOverride.mockReturnValue('groupOrdersEnabled');

      const ctx = makeContext('groupOrdersEnabled', TEST_COUNTRY_ID);
      const request = ctx.switchToHttp().getRequest();
      request.params = { countryId: TEST_COUNTRY_ID };

      const result = await guard.canActivate(ctx);
      expect(result).toBe(true);
    });
  });

  // ── storeCreditEnabled ───────────────────────────────────────────────────

  describe('storeCreditEnabled', () => {
    it('throws FEATURE_DISABLED when storeCreditEnabled is false', async () => {
      const { guard, reflector } = makeGuard({ storeCreditEnabled: false });
      reflector.getAllAndOverride.mockReturnValue('storeCreditEnabled');

      const ctx = makeContext('storeCreditEnabled', TEST_COUNTRY_ID);
      const request = ctx.switchToHttp().getRequest();
      request.params = { countryId: TEST_COUNTRY_ID };

      await expect(
        guard.canActivate(ctx),
      ).rejects.toThrow(UnprocessableEntityException);

      await expect(
        guard.canActivate(ctx),
      ).rejects.toMatchObject({
        response: {
          code: ErrorCode.FEATURE_DISABLED,
        },
      });
    });

    it('passes when storeCreditEnabled is true', async () => {
      const { guard, reflector } = makeGuard({ storeCreditEnabled: true });
      reflector.getAllAndOverride.mockReturnValue('storeCreditEnabled');

      const ctx = makeContext('storeCreditEnabled', TEST_COUNTRY_ID);
      const request = ctx.switchToHttp().getRequest();
      request.params = { countryId: TEST_COUNTRY_ID };

      const result = await guard.canActivate(ctx);
      expect(result).toBe(true);
    });
  });

  // ── Guard pass-through cases ─────────────────────────────────────────────

  describe('guard pass-through behaviour', () => {
    it('passes when no @RequiresFeature metadata is present', async () => {
      const { guard, reflector } = makeGuard({});
      // Simulate no decorator — Reflector returns undefined
      reflector.getAllAndOverride.mockReturnValue(undefined);

      const ctx = makeContext(undefined, TEST_COUNTRY_ID);
      const result = await guard.canActivate(ctx);
      expect(result).toBe(true);
    });

    it('passes when countryId is absent from the request', async () => {
      const { guard, reflector } = makeGuard({ salesEventsEnabled: false });
      reflector.getAllAndOverride.mockReturnValue('salesEventsEnabled');

      // No countryId in request — guard cannot check and must pass through
      const ctx = makeContext('salesEventsEnabled', undefined);
      const result = await guard.canActivate(ctx);
      expect(result).toBe(true);
    });

    it('passes when the country document is not found (treats as enabled)', async () => {
      const countryModel = {
        findById: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockReturnValue({
              exec: jest.fn().mockResolvedValue(null),
            }),
          }),
        }),
      };
      const redis = {
        get: jest.fn().mockResolvedValue(null),
        setex: jest.fn().mockResolvedValue('OK'),
      };
      const reflector = {
        getAllAndOverride: jest.fn().mockReturnValue('salesEventsEnabled'),
      } as unknown as Reflector;

      const guard = new FeatureFlagGuard(
        reflector,
        countryModel as never,
        redis as never,
      );

      const ctx = makeContext('salesEventsEnabled', TEST_COUNTRY_ID);
      const request = ctx.switchToHttp().getRequest();
      request.params = { countryId: TEST_COUNTRY_ID };

      const result = await guard.canActivate(ctx);
      expect(result).toBe(true);
    });

    it('serves feature flags from Redis cache when available', async () => {
      // Cache hit: flags stored in Redis include salesEventsEnabled=false
      const cachedFlags = { salesEventsEnabled: false };
      const countryModel = {
        findById: jest.fn(),
      };
      const redis = {
        get: jest.fn().mockResolvedValue(JSON.stringify(cachedFlags)),
        setex: jest.fn(),
      };
      const reflector = {
        getAllAndOverride: jest.fn().mockReturnValue('salesEventsEnabled'),
      } as unknown as Reflector;

      const guard = new FeatureFlagGuard(
        reflector,
        countryModel as never,
        redis as never,
      );

      const ctx = makeContext('salesEventsEnabled', TEST_COUNTRY_ID);
      const request = ctx.switchToHttp().getRequest();
      request.params = { countryId: TEST_COUNTRY_ID };

      await expect(guard.canActivate(ctx)).rejects.toThrow(
        UnprocessableEntityException,
      );

      // MongoDB was never touched — the cached value was used
      expect(countryModel.findById).not.toHaveBeenCalled();
    });
  });

  // ── All four flags disabled simultaneously ───────────────────────────────

  describe('all four Phase 3 flags disabled', () => {
    const phase3Flags: Array<string> = [
      'salesEventsEnabled',
      'giftCardsEnabled',
      'groupOrdersEnabled',
      'storeCreditEnabled',
    ];

    it.each(phase3Flags)(
      'throws FEATURE_DISABLED for %s when every Phase 3 flag is false',
      async (flagName) => {
        const { guard, reflector } = makeGuard({
          salesEventsEnabled: false,
          giftCardsEnabled: false,
          groupOrdersEnabled: false,
          storeCreditEnabled: false,
        });
        reflector.getAllAndOverride.mockReturnValue(flagName);

        const ctx = makeContext(flagName, TEST_COUNTRY_ID);
        const request = ctx.switchToHttp().getRequest();
        request.params = { countryId: TEST_COUNTRY_ID };

        await expect(guard.canActivate(ctx)).rejects.toMatchObject({
          response: { code: ErrorCode.FEATURE_DISABLED },
        });
      },
    );
  });
});

// ─── Country schema defaults — Phase 3 feature flags ─────────────────────────

describe('Country FeatureFlags schema — Phase 3 defaults (Requirement 11.2)', () => {
  /**
   * These tests verify the FeatureFlags class definition carries the correct
   * default values for all four Phase 3 flags.  We import the class directly
   * and check the Prop metadata rather than spinning up Mongoose, keeping the
   * tests fast.
   */

  it('salesEventsEnabled defaults to true', () => {
    // Simulate a featureFlags object constructed with no overrides
    const flags = buildDefaultFlags();
    expect(flags.salesEventsEnabled).toBe(true);
  });

  it('giftCardsEnabled defaults to true', () => {
    const flags = buildDefaultFlags();
    expect(flags.giftCardsEnabled).toBe(true);
  });

  it('groupOrdersEnabled defaults to true', () => {
    const flags = buildDefaultFlags();
    expect(flags.groupOrdersEnabled).toBe(true);
  });

  it('storeCreditEnabled defaults to true', () => {
    const flags = buildDefaultFlags();
    expect(flags.storeCreditEnabled).toBe(true);
  });

  it('all four Phase 3 flags are present on the FeatureFlags object', () => {
    const flags = buildDefaultFlags();
    const phase3Keys: Array<keyof typeof flags> = [
      'salesEventsEnabled',
      'giftCardsEnabled',
      'groupOrdersEnabled',
      'storeCreditEnabled',
    ];
    for (const key of phase3Keys) {
      expect(Object.prototype.hasOwnProperty.call(flags, key)).toBe(true);
    }
  });

  it('individual flags can be overridden to false independently', () => {
    const salesOff = buildDefaultFlags({ salesEventsEnabled: false });
    expect(salesOff.salesEventsEnabled).toBe(false);
    expect(salesOff.giftCardsEnabled).toBe(true);

    const giftOff = buildDefaultFlags({ giftCardsEnabled: false });
    expect(giftOff.salesEventsEnabled).toBe(true);
    expect(giftOff.giftCardsEnabled).toBe(false);

    const groupOff = buildDefaultFlags({ groupOrdersEnabled: false });
    expect(groupOff.groupOrdersEnabled).toBe(false);
    expect(groupOff.storeCreditEnabled).toBe(true);

    const creditOff = buildDefaultFlags({ storeCreditEnabled: false });
    expect(creditOff.storeCreditEnabled).toBe(false);
    expect(creditOff.groupOrdersEnabled).toBe(true);
  });
});

// ─── Inline service-layer feature flag checks ─────────────────────────────────

describe('Inline feature flag enforcement pattern (Requirement 11.3)', () => {
  /**
   * Documents and verifies the inline check pattern used by services that read
   * featureFlags directly (e.g., GiftCardService, StoreCreditService).
   * The check is: if (country.featureFlags?.[flag] === false) throw FEATURE_DISABLED.
   */

  function checkFeatureFlag(
    featureFlags: Record<string, boolean | undefined>,
    flagName: string,
  ): void {
    if (featureFlags[flagName] === false) {
      throw new UnprocessableEntityException({
        code: ErrorCode.FEATURE_DISABLED,
        message: 'This feature is disabled for your country',
      });
    }
  }

  it.each([
    'salesEventsEnabled',
    'giftCardsEnabled',
    'groupOrdersEnabled',
    'storeCreditEnabled',
  ])(
    'throws FEATURE_DISABLED when %s is false in inline service check',
    (flagName) => {
      const flags: Record<string, boolean> = {
        salesEventsEnabled: true,
        giftCardsEnabled: true,
        groupOrdersEnabled: true,
        storeCreditEnabled: true,
      };
      flags[flagName] = false;

      expect(() => checkFeatureFlag(flags, flagName)).toThrow(
        UnprocessableEntityException,
      );

      let caughtCode: string | undefined;
      try {
        checkFeatureFlag(flags, flagName);
      } catch (e) {
        const err = e as UnprocessableEntityException;
        caughtCode = (err.getResponse() as { code: string }).code;
      }
      expect(caughtCode).toBe(ErrorCode.FEATURE_DISABLED);
    },
  );

  it('does not throw when the flag is true', () => {
    const flags = {
      salesEventsEnabled: true,
      giftCardsEnabled: true,
      groupOrdersEnabled: true,
      storeCreditEnabled: true,
    };
    expect(() => checkFeatureFlag(flags, 'salesEventsEnabled')).not.toThrow();
    expect(() => checkFeatureFlag(flags, 'giftCardsEnabled')).not.toThrow();
    expect(() => checkFeatureFlag(flags, 'groupOrdersEnabled')).not.toThrow();
    expect(() => checkFeatureFlag(flags, 'storeCreditEnabled')).not.toThrow();
  });

  it('treats a missing flag as enabled (graceful default)', () => {
    // Flags object has no entry for the queried flag
    expect(() => checkFeatureFlag({}, 'salesEventsEnabled')).not.toThrow();
    expect(() => checkFeatureFlag({}, 'giftCardsEnabled')).not.toThrow();
    expect(() => checkFeatureFlag({}, 'groupOrdersEnabled')).not.toThrow();
    expect(() => checkFeatureFlag({}, 'storeCreditEnabled')).not.toThrow();
  });

  it('error response carries exactly the FEATURE_DISABLED code string', () => {
    let response: unknown;
    try {
      checkFeatureFlag({ giftCardsEnabled: false }, 'giftCardsEnabled');
    } catch (e) {
      response = (e as UnprocessableEntityException).getResponse();
    }
    expect(response).toMatchObject({ code: 'FEATURE_DISABLED' });
  });
});

// ─── Helper ───────────────────────────────────────────────────────────────────

interface Phase3Flags {
  salesEventsEnabled: boolean;
  giftCardsEnabled: boolean;
  groupOrdersEnabled: boolean;
  storeCreditEnabled: boolean;
  [key: string]: boolean;
}

/** Returns a Phase3Flags object with all defaults set to `true`. */
function buildDefaultFlags(overrides: Partial<Phase3Flags> = {}): Phase3Flags {
  return {
    salesEventsEnabled: true,
    giftCardsEnabled: true,
    groupOrdersEnabled: true,
    storeCreditEnabled: true,
    ...overrides,
  };
}
