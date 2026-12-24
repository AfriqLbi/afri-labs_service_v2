import { Inject, Injectable, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";
import { AppLoggerService } from "../../../core/logging/logger.service";
import {
  redisClientOptions,
  attachRedisPing,
} from "../../../core/redis/redis-connection";

export const CATALOGUE_REDIS_CLIENT = "CATALOGUE_REDIS_CLIENT";
export const CACHE_TTL_SECONDS = 300;

export function cacheKey(storeId: string, slug: string): string {
  return `product:${storeId}:${slug}`;
}

/**
 * CatalogueCacheService – cache-aside Redis wrapper for product pages.
 *
 * Uses the shared `redisUrl` configuration; the Redis client is created
 * lazily once per process and reused (single connection pattern).
 * All Redis errors are swallowed: cache must never break reads.
 * Requirements: 51.1, 51.4, 51.5
 */
@Injectable()
export class CatalogueCacheService {
  private client: Redis | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly logger: AppLoggerService,
    @Optional()
    @Inject(CATALOGUE_REDIS_CLIENT)
    private readonly injectedClient?: Redis | null,
  ) {}

  private redis(): Redis | null {
    if (this.injectedClient) return this.injectedClient;
    if (!this.client) {
      const url = this.config.get<string>("redisUrl");
      if (!url) return null;
      this.client = new Redis(url, redisClientOptions());
      attachRedisPing(this.client);
    }
    return this.client;
  }

  async get(storeId: string, slug: string): Promise<unknown | null> {
    try {
      const redis = this.redis();
      if (!redis) return null;
      const raw = await redis.get(cacheKey(storeId, slug));
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (err) {
      this.logger.warn(
        `catalogue cache get failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  async set(storeId: string, slug: string, data: unknown): Promise<void> {
    try {
      const redis = this.redis();
      if (!redis) return;
      await redis.set(
        cacheKey(storeId, slug),
        JSON.stringify(data),
        "EX",
        CACHE_TTL_SECONDS,
      );
    } catch (err) {
      this.logger.warn(
        `catalogue cache set failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async invalidate(storeId: string, slug: string): Promise<void> {
    try {
      const redis = this.redis();
      if (!redis) return;
      await redis.del(cacheKey(storeId, slug));
    } catch (err) {
      this.logger.warn(
        `catalogue cache invalidate failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
