import type { Redis as RedisClient, RedisOptions } from "ioredis";

/**
 * Shared Redis connection tuning for Render's managed Redis.
 *
 * Symptom this file exists for: periodic socket-level EPIPE / ECONNRESET
 * bursts across every Redis client at once. Whatever sits between the app
 * and Redis (an idle-timeout on Render's Redis or its TLS proxy for the
 * external address) treats a connection with no *commands* as idle — TCP
 * keepalive probes alone do not reset that clock — then closes it. The next
 * queued command write hits a dead socket and logs EPIPE.
 *
 * The remedies here are:
 *   1. TCP keepalive (best-effort; helps kernel-level idleness).
 *   2. An application-level PING heartbeat every 20s — actual Redis
 *      traffic that resets any L7 idle timer.
 *   3. Capped retry backoff so any drop that still occurs heals quickly.
 *
 * NOTE on construction: ioredis ignores a `url` key inside an options
 * object. Always build clients as `new Redis(url, redisClientOptions(url))`.
 */

const KEEPALIVE_MS = 30_000;
const PING_INTERVAL_MS = 20_000;
const MAX_RETRY_DELAY_MS = 3_000;

/** Backoff capped so reconnects stay snappy without hammering Redis. */
export function redisRetryStrategy(times: number): number {
  return Math.min(500 * 2 ** Math.max(0, times - 1), MAX_RETRY_DELAY_MS);
}

/**
 * Options for plain request-serving clients (feature-flag guard, catalogue
 * cache). Keeps maxRetriesPerRequest bounded so guards fail fast rather than
 * queueing indefinitely while Redis is unreachable.
 *
 * Returns options WITHOUT the url — pair with `new Redis(url, opts)`.
 */
export function redisClientOptions(): RedisOptions {
  return {
    lazyConnect: true,
    keepAlive: KEEPALIVE_MS,
    retryStrategy: redisRetryStrategy,
    maxRetriesPerRequest: 1,
  };
}

/**
 * Options for BullMQ's shared connection. BullMQ requires
 * maxRetriesPerRequest to be null for its blocking connections and sets it
 * internally, so it is deliberately not set here. Unlike plain ioredis,
 * BullMQ DOES honour a `url` key inside its connection object.
 */
export function redisQueueConnectionOptions(
  url: string,
): Record<string, unknown> {
  return {
    url,
    keepAlive: KEEPALIVE_MS,
    retryStrategy: redisRetryStrategy,
    enableReadyCheck: true,
  };
}

/**
 * Application-level heartbeat: issue a PING every 20s so the connection
 * always carries real Redis traffic. This is the load-bearing fix for
 * proxies whose idle detection ignores TCP keepalive probes.
 *
 * Failures are swallowed — a Redis outage must not produce unhandled
 * rejections from the heartbeat itself.
 */
export function attachRedisPing(client: RedisClient): void {
  const timer = setInterval(() => {
    client
      .ping()
      .catch(() => {
        // Down or reconnecting — ioredis retries per retryStrategy.
      })
      .then(
        () => undefined,
        () => undefined,
      );
  }, PING_INTERVAL_MS);

  // Never hold the event loop open on shutdown.
  if (typeof timer.unref === "function") timer.unref();

  client.on("close", () => clearInterval(timer));
}
