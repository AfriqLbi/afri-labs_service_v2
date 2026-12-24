import type { RedisOptions } from "ioredis";

/**
 * Shared Redis connection tuning for Render's managed Redis.
 *
 * Symptom this file exists for: periodic socket-level EPIPE / ECONNRESET
 * bursts every few minutes across every Redis client at once. Render's Redis
 * closes connections it considers idle; Node keeps the dead socket, the next
 * command write hits EPIPE, and ioredis only heals after the failure is
 * already logged.
 *
 * The options below keep the socket visibly active and make reconnection
 * cheap and quiet:
 *   - keepAlive 30s sends TCP keepalive probes so the connection never looks idle.
 *   - retryStrategy caps backoff at 3s so a dropped link is restored quickly.
 *   - lazyConnect lets boot proceed while Redis is still coming up.
 */

const KEEPALIVE_MS = 30_000;
const MAX_RETRY_DELAY_MS = 3_000;

/** Backoff capped so reconnects stay snappy without hammering Redis. */
export function redisRetryStrategy(times: number): number {
  return Math.min(500 * 2 ** Math.max(0, times - 1), MAX_RETRY_DELAY_MS);
}

/**
 * Options for plain request-serving clients (feature-flag guard, catalogue
 * cache). Keeps maxRetriesPerRequest bounded so guards fail fast rather than
 * queueing indefinitely while Redis is unreachable.
 */
export function redisClientOptions(url: string): RedisOptions & { url: string } {
  return {
    url,
    lazyConnect: true,
    keepAlive: KEEPALIVE_MS,
    retryStrategy: redisRetryStrategy,
    maxRetriesPerRequest: 1,
  };
}

/**
 * Options for BullMQ's shared connection. BullMQ requires
 * maxRetriesPerRequest to be null for its blocking connections and sets it
 * internally when given plain connection options, so it is deliberately not
 * set here.
 */
export function redisQueueConnectionOptions(url: string): Record<string, unknown> {
  return {
    url,
    keepAlive: KEEPALIVE_MS,
    retryStrategy: redisRetryStrategy,
    enableReadyCheck: true,
  };
}
