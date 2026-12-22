import { SetMetadata } from '@nestjs/common';

export const REQUIRES_FEATURE_KEY = 'requiresFeature';

/**
 * Marks a route handler as requiring a specific Country feature flag to be
 * enabled. The `FeatureFlagGuard` reads this metadata, resolves the target
 * country from the request, and throws HTTP 422 `FEATURE_DISABLED` when the
 * flag is `false`.
 *
 * @example
 *   @RequiresFeature('posEnabled')
 *   @Post('orders')
 *   createPosOrder() { ... }
 */
export const RequiresFeature = (flag: string) =>
  SetMetadata(REQUIRES_FEATURE_KEY, flag);
