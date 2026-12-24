import { Redis, type RedisOptions } from "ioredis";

/**
 * Shared Redis connection tuning for Render's managed Redis.
 *
 * Symptom this file exists for: periodic socket-level EPIPE / ECONNRESET
 * bursts across every Redis client at once, every few minutes. Render's
 * free-tier Redis is recycled/restarted on that cadence, severing all
 * sockets simultaneously; the next queued command write then fails with
 * EPIPE and printed a full stack trace per socket.
 *
 * Remedies here:
 *   1. TCP keepalive (kernel-level idleness, best effort).
 *   2. A 20s application-level PING heartbeat — real Redis traffic that
 *      resets any idle detector that watches commands rather than packets.
 *   3. Capped retry backoff so each recycle heals within one retry.
 *   4. One throttled warn line per recycle window instead of stack spam.
 *
 * NOTE: ioredis ignores a `url` key inside an options object — always build
 * clients as `new Redis(url, options)`.
 */

const KEEPALIVE_MS = 30_000;
const PING_INTERVAL_MS = 20_000;
const MAX_RETRY_DELAY_MS = 3_000;
const ERROR_LOG_THROTTLE_MS = 30_000;

/** Backoff capped so reconnects stay snappy without hammering Redis. */
export function redisRetryStrategy(times: number): number {
  return Math.min(500 * 2 ** Math.max(0, times - 1), MAX_RETRY_DELAY_MS);
}

/**
 * Options for plain request-serving clients (feature-flag guard, catalogue
 * cache). Keeps maxRetriesPerRequest bounded so guards fail fast rather than
 * queueing indefinitely while Redis is unreachable.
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
 * Shared BullMQ command connection.
 *
 * Returning ONE ioredis instance (instead of plain options) lets every queue
 * reuse the same base client — BullMQ duplicates it internally only where
 * blocking commands need a dedicated socket — which cuts total sockets
 * dramatically versus options-per-connection. The client carries:
 *   - maxRetriesPerRequest: null — BullMQ's requirement for blocking use
 *   - TCP keepalive + capped retry backoff
 *   - the PING heartbeat, so the shared command socket always carries traffic
 *   - a throttled error listener replacing per-socket stack traces
 */
export function redisSharedQueueClient(url: string): Redis {
  const client = new Redis(url, {
    lazyConnect: false,
    keepAlive: KEEPALIVE_MS,
    retryStrategy: redisRetryStrategy,
    maxRetriesPerRequest: null,
    enableOfflineQueue: true,
  });

  attachRedisPing(client);
  attachThrottledErrorLog(client);

  return client;
}

/**
 * Application-level heartbeat: issue a PING every 20s so the connection
 * always carries real Redis traffic — the load-bearing fix for idle
 * detectors that ignore TCP keepalive probes.
 *
 * Failures are swallowed — a Redis outage must not produce unhandled
 * rejections from the heartbeat itself.
 */
export function attachRedisPing(client: Redis): void {
  const timer = setInterval(() => {
    client
      .ping()
      .then(
        () => undefined,
        () => undefined,
      )
      .catch(() => undefined);
  }, PING_INTERVAL_MS);

  // Never hold the event loop open on shutdown.
  if (typeof timer.unref === "function") timer.unref();

  client.on("close", () => clearInterval(timer));
}

/** One short warn line per throttle window; reconnects are handled by ioredis. */
function attachThrottledErrorLog(client: Redis): void {
  let lastLoggedAt = 0;
  client.on("error", (err: Error & { code?: string }) => {
    const now = Date.now();
    if (now - lastLoggedAt < ERROR_LOG_THROTTLE_MS) return;
    lastLoggedAt = now;
    console.warn(
      `[redis] connection error ${err?.code ?? ""} ${err?.message ?? ""} — reconnecting`,
    );
  });
}
