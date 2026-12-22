import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Redis } from 'ioredis';
import { Request } from 'express';
import {
  Country,
  CountryDocument,
} from '../../modules/organisation/schemas/country.schema';
import { REQUIRES_FEATURE_KEY } from '../../shared/decorators/requires-feature.decorator';
import { ErrorCode } from '../../shared/types/error-codes';

export const REDIS_CLIENT = 'REDIS_CLIENT';

/** TTL in seconds for the cached Country feature-flags payload. */
const FEATURE_CACHE_TTL_SECONDS = 30;

/**
 * Guard that enforces country-level feature flags.
 *
 * Usage: apply `@RequiresFeature('posEnabled')` to a route handler. The guard:
 *   1. Skips when no `@RequiresFeature` metadata is present.
 *   2. Resolves `countryId` from route params, body, or query string.
 *   3. Reads the Country document (cached in Redis for 30s).
 *   4. Throws HTTP 422 `FEATURE_DISABLED` if `featureFlags[flag] === false`.
 *
 * Requirement 1.3
 */
@Injectable()
export class FeatureFlagGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @InjectModel(Country.name)
    private readonly countryModel: Model<CountryDocument>,
    @Inject(REDIS_CLIENT)
    private readonly redis: Redis,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const flagName = this.reflector.getAllAndOverride<string | undefined>(
      REQUIRES_FEATURE_KEY,
      [context.getHandler(), context.getClass()],
    );

    // No feature-flag requirement on this handler — pass through.
    if (!flagName) return true;

    const request = context.switchToHttp().getRequest<Request>();

    const countryId: string | undefined =
      (request.params?.['countryId'] as string | undefined) ??
      (request.body?.countryId as string | undefined) ??
      (request.query?.['countryId'] as string | undefined);

    if (!countryId) {
      // If there is no countryId to check against, let the downstream handler
      // decide — it will produce its own validation error.
      return true;
    }

    const featureFlags = await this.getFeatureFlags(countryId);

    // Treat missing flag as enabled (graceful default for flags added later).
    if (featureFlags !== null && featureFlags[flagName] === false) {
      throw new UnprocessableEntityException({
        code: ErrorCode.FEATURE_DISABLED,
        message: 'This feature is disabled for your country',
      });
    }

    return true;
  }

  /**
   * Fetches the featureFlags sub-document for the given country, with a 30s
   * Redis cache keyed `feature:country:{countryId}`.
   *
   * Returns `null` when the country is not found (caller treats as enabled).
   */
  private async getFeatureFlags(
    countryId: string,
  ): Promise<Record<string, boolean> | null> {
    const cacheKey = `feature:country:${countryId}`;

    try {
      const cached = await this.redis.get(cacheKey);
      if (cached !== null) {
        return JSON.parse(cached) as Record<string, boolean>;
      }
    } catch {
      // Redis miss/failure — fall through to Mongo.
    }

    const country = await this.countryModel
      .findById(countryId)
      .select('featureFlags guestCheckoutEnabled')
      .lean()
      .exec();

    if (!country) return null;

    // Merge top-level guestCheckoutEnabled into featureFlags for backward
    // compatibility (Requirement 1.5).
    const flags: Record<string, boolean> = {
      guestCheckoutEnabled: country.guestCheckoutEnabled ?? true,
      ...((country as unknown as { featureFlags?: Record<string, boolean> })
        .featureFlags ?? {}),
    };

    try {
      await this.redis.setex(
        cacheKey,
        FEATURE_CACHE_TTL_SECONDS,
        JSON.stringify(flags),
      );
    } catch {
      // Cache write failure is non-fatal.
    }

    return flags;
  }
}
