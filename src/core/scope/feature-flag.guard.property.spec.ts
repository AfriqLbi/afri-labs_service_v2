/**
 * FeatureFlagGuard Property Tests
 *
 * Property 1: Feature Flag Guard Is Universal
 *
 * Validates: Requirements 1.3, 3.2, 8.1, 9.2, 10.2
 *
 * For any feature-gated operation (guest checkout, POS order creation, custom
 * request submission, gift order creation, return request submission) and any
 * Country whose corresponding feature flag is set to `false`, the System SHALL
 * return HTTP 422 with error code `FEATURE_DISABLED` regardless of the
 * caller's role or any other request parameter.
 */

import "reflect-metadata";
import fc from "fast-check";
import { ExecutionContext, UnprocessableEntityException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { FeatureFlagGuard, REDIS_CLIENT } from "./feature-flag.guard";
import { REQUIRES_FEATURE_KEY } from "../../shared/decorators/requires-feature.decorator";
import { ErrorCode } from "../../shared/types/error-codes";

// ─── Constants ───────────────────────────────────────────────────────────────

const FEATURE_FLAGS = [
  "guestCheckoutEnabled",
  "posEnabled",
  "customRequestsEnabled",
  "giftsEnabled",
  "returnsEnabled",
] as const;

type FeatureFlag = (typeof FEATURE_FLAGS)[number];

const ROLES = [
  "super_admin",
  "country_manager",
  "store_manager",
  "store_staff",
  "tailor",
  "customer",
  "guest",
];

/** A syntactically valid 24-hex-char ObjectId string. */
const VALID_OBJECT_ID = "507f1f77bcf86cd799439011";

// ─── Generators ──────────────────────────────────────────────────────────────

/** Pick one of the five feature-flag names. */
const featureFlagArb = fc.constantFrom(...FEATURE_FLAGS);

/** ObjectId-shaped string (24 hex chars). */
const objectIdArb = fc
  .hexaString({ minLength: 24, maxLength: 24 })
  .map((s) => s.toLowerCase());

/** Any caller role — guard outcome must be independent of this. */
const roleArb = fc.constantFrom(...ROLES);

/** Source from which countryId is resolved: params, body, or query. */
const countryIdSourceArb = fc.constantFrom(
  "params",
  "body",
  "query",
) as fc.Arbitrary<"params" | "body" | "query">;

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Build a minimal ExecutionContext mock.
 * - `flagName` is the value returned by Reflector for REQUIRES_FEATURE_KEY.
 * - `countryId` is placed in `request[source].countryId`.
 * - `role` is included in the JWT payload but must not affect guard outcome.
 */
function makeContext(
  flagName: string | undefined,
  countryId: string,
  role: string,
  source: "params" | "body" | "query",
): ExecutionContext {
  const request: Record<string, unknown> = {
    params: {},
    body: {},
    query: {},
    headers: { authorization: `Bearer mock-token` },
    user: { roles: [role] },
  };

  // Place countryId in the designated source.
  (request[source] as Record<string, string>)["countryId"] = countryId;

  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

/**
 * Build a Reflector mock that returns `flagName` for REQUIRES_FEATURE_KEY.
 * Pass `undefined` to simulate an undecorated handler.
 */
function makeReflector(flagName: string | undefined): Reflector {
  return {
    getAllAndOverride: jest
      .fn()
      .mockImplementation((key: symbol | string) =>
        key === REQUIRES_FEATURE_KEY ? flagName : undefined,
      ),
  } as unknown as Reflector;
}

/**
 * Build a Country model mock that returns the given featureFlags map.
 * Returns `null` when `countryExists` is false.
 */
function makeCountryModel(
  flags: Record<string, boolean>,
  countryExists = true,
) {
  const doc = countryExists
    ? { guestCheckoutEnabled: true, featureFlags: flags }
    : null;

  return {
    findById: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(doc),
    }),
  };
}

/**
 * Build a Redis mock that always reports a cache miss (returns null for GET),
 * so the guard always hits the Country model.
 */
function makeRedisMiss() {
  return {
    get: jest.fn().mockResolvedValue(null),
    setex: jest.fn().mockResolvedValue("OK"),
  };
}

/** Build the guard with the given collaborator mocks. */
function makeGuard(
  reflector: Reflector,
  countryModel: ReturnType<typeof makeCountryModel>,
  redis: ReturnType<typeof makeRedisMiss>,
): FeatureFlagGuard {
  return new FeatureFlagGuard(
    reflector,
    countryModel as never,
    redis as never,
  );
}

// ─── Property Tests ──────────────────────────────────────────────────────────

describe(
  "Property 1: Feature Flag Guard Is Universal — Validates: Requirements 1.3, 3.2, 8.1, 9.2, 10.2",
  () => {
    // ── Property 1a ──────────────────────────────────────────────────────────
    it(
      "property: when featureFlags[flag] === false the guard ALWAYS throws HTTP 422 FEATURE_DISABLED " +
        "regardless of caller role or countryId source",
      async () => {
        await fc.assert(
          fc.asyncProperty(
            featureFlagArb,
            objectIdArb,
            roleArb,
            countryIdSourceArb,
            async (flagName, countryId, role, source) => {
              // All other flags are true; only the targeted one is false.
              const flags: Record<string, boolean> = {
                guestCheckoutEnabled: true,
                posEnabled: true,
                customRequestsEnabled: true,
                giftsEnabled: true,
                returnsEnabled: true,
              };
              flags[flagName] = false;

              const guard = makeGuard(
                makeReflector(flagName),
                makeCountryModel(flags),
                makeRedisMiss(),
              );

              const ctx = makeContext(flagName, countryId, role, source);

              let threw = false;
              try {
                await guard.canActivate(ctx);
              } catch (err) {
                threw = true;
                expect(err).toBeInstanceOf(UnprocessableEntityException);
                const body = (err as UnprocessableEntityException).getResponse() as {
                  code: string;
                };
                expect(body.code).toBe(ErrorCode.FEATURE_DISABLED);
              }

              return threw;
            },
          ),
          { numRuns: 100 },
        );
      },
    );

    // ── Property 1b ──────────────────────────────────────────────────────────
    it(
      "property: when featureFlags[flag] === true the guard ALWAYS returns true " +
        "regardless of caller role or countryId source",
      async () => {
        await fc.assert(
          fc.asyncProperty(
            featureFlagArb,
            objectIdArb,
            roleArb,
            countryIdSourceArb,
            async (flagName, countryId, role, source) => {
              const flags: Record<string, boolean> = {
                guestCheckoutEnabled: true,
                posEnabled: true,
                customRequestsEnabled: true,
                giftsEnabled: true,
                returnsEnabled: true,
              };
              // The targeted flag is explicitly true.
              flags[flagName] = true;

              const guard = makeGuard(
                makeReflector(flagName),
                makeCountryModel(flags),
                makeRedisMiss(),
              );

              const ctx = makeContext(flagName, countryId, role, source);
              const result = await guard.canActivate(ctx);
              return result === true;
            },
          ),
          { numRuns: 100 },
        );
      },
    );

    // ── Property 1c ──────────────────────────────────────────────────────────
    it(
      "property: when no @RequiresFeature metadata is present the guard ALWAYS returns true " +
        "regardless of featureFlags state",
      async () => {
        await fc.assert(
          fc.asyncProperty(
            featureFlagArb,
            objectIdArb,
            roleArb,
            // Generate arbitrary flag states (true or false) — should not matter.
            fc.record({
              guestCheckoutEnabled: fc.boolean(),
              posEnabled: fc.boolean(),
              customRequestsEnabled: fc.boolean(),
              giftsEnabled: fc.boolean(),
              returnsEnabled: fc.boolean(),
            }),
            async (flagName, countryId, role, flags) => {
              // Simulate an undecorated handler: reflector returns undefined.
              const guard = makeGuard(
                makeReflector(undefined),
                makeCountryModel(flags),
                makeRedisMiss(),
              );

              const ctx = makeContext(flagName, countryId, role, "params");
              const result = await guard.canActivate(ctx);
              return result === true;
            },
          ),
          { numRuns: 100 },
        );
      },
    );

    // ── Property 1d (edge case) ───────────────────────────────────────────────
    it(
      "property: when the country document is not found the guard ALWAYS returns true " +
        "(graceful pass-through — downstream validates existence)",
      async () => {
        await fc.assert(
          fc.asyncProperty(
            featureFlagArb,
            objectIdArb,
            roleArb,
            async (flagName, countryId, role) => {
              const guard = makeGuard(
                makeReflector(flagName),
                // country does not exist in DB
                makeCountryModel({}, false),
                makeRedisMiss(),
              );

              const ctx = makeContext(flagName, countryId, role, "params");
              const result = await guard.canActivate(ctx);
              return result === true;
            },
          ),
          { numRuns: 100 },
        );
      },
    );

    // ── Property 1e (cache hit path) ─────────────────────────────────────────
    it(
      "property: when feature flag is false and value comes from Redis cache " +
        "the guard STILL throws FEATURE_DISABLED",
      async () => {
        await fc.assert(
          fc.asyncProperty(
            featureFlagArb,
            objectIdArb,
            roleArb,
            async (flagName, countryId, role) => {
              // All flags false in cached payload.
              const cachedFlags: Record<string, boolean> = {
                guestCheckoutEnabled: false,
                posEnabled: false,
                customRequestsEnabled: false,
                giftsEnabled: false,
                returnsEnabled: false,
              };

              const redisHit = {
                get: jest.fn().mockResolvedValue(JSON.stringify(cachedFlags)),
                setex: jest.fn(),
              };

              const guard = makeGuard(
                makeReflector(flagName),
                makeCountryModel({}), // should not be called
                redisHit as never,
              );

              const ctx = makeContext(flagName, countryId, role, "params");

              let threw = false;
              try {
                await guard.canActivate(ctx);
              } catch (err) {
                threw = true;
                expect(err).toBeInstanceOf(UnprocessableEntityException);
                const body = (err as UnprocessableEntityException).getResponse() as {
                  code: string;
                };
                expect(body.code).toBe(ErrorCode.FEATURE_DISABLED);
              }

              return threw;
            },
          ),
          { numRuns: 100 },
        );
      },
    );
  },
);
