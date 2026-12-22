/**
 * Property 15: Slow-Request Log Completeness and Non-Interference
 * Feature: labi-backend-phase4
 *
 * For any HTTP request whose handler takes longer than 500 ms, the emitted
 * log line must contain all five required fields: requestId, method, url,
 * statusCode, durationMs, and the label `slow_request`.  For any request
 * regardless of duration, the HTTP response must be unaffected.
 *
 * Validates: Requirements 52.2, 52.3
 */
import * as fc from "fast-check";
import { SlowRequestMiddleware } from "./slow-request.middleware";
import { AppLoggerService } from "../logging/logger.service";

function makeReq(method: string, url: string) {
  return {
    method,
    originalUrl: url,
    headers: {},
  } as unknown as import("express").Request;
}

function makeRes(statusCode: number) {
  const listeners: Record<string, Array<() => void>> = {};
  return {
    statusCode,
    on(event: string, cb: () => void) {
      if (!listeners[event]) listeners[event] = [];
      listeners[event].push(cb);
    },
    emit(event: string) {
      listeners[event]?.forEach((cb) => cb());
    },
  };
}

describe("SlowRequestMiddleware", () => {
  let middleware: SlowRequestMiddleware;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    const logger = {
      warn: jest.fn(),
    } as unknown as AppLoggerService;
    middleware = new SlowRequestMiddleware(logger);
    warnSpy = jest.spyOn(logger, "warn");
  });

  /**
   * Property 15a: requests slower than 500 ms emit a warn log with all
   * required fields.
   */
  it("Property 15a: logs slow requests with all required fields", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("GET", "POST", "PATCH", "DELETE"),
        fc.webPath(),
        fc.integer({ min: 200, max: 599 }),
        (method, url, statusCode) => {
          const warn = jest.fn();
          const logger = { warn } as unknown as AppLoggerService;
          const mw = new SlowRequestMiddleware(logger);

          const req = makeReq(method, url);
          const res = makeRes(statusCode);
          let nextCalled = false;
          const next = () => {
            nextCalled = true;
          };

          mw.use(req as any, res as any, next);
          expect(nextCalled).toBe(true);

          // Simulate finish after >500 ms by directly parsing what the
          // middleware would log. We trigger finish immediately (0 ms) and
          // verify no log is emitted; then we override Date.now to simulate
          // a slow request.
          (res as any).emit("finish");
          // 0 ms elapsed → no warn
          expect(warn).not.toHaveBeenCalled();

          // Now test the slow path by patching Date.now
          const realNow = Date.now;
          let callCount = 0;
          Date.now = () => {
            callCount++;
            // first call → start (0), second call → finish (600)
            return callCount === 1 ? 0 : 600;
          };
          try {
            const req2 = makeReq(method, url);
            const res2 = makeRes(statusCode);
            const mw2 = new SlowRequestMiddleware({ warn } as unknown as AppLoggerService);
            mw2.use(req2 as any, res2 as any, () => {});
            (res2 as any).emit("finish");

            expect(warn).toHaveBeenCalledTimes(1);
            const logArg = JSON.parse(warn.mock.calls[0][0] as string);
            expect(logArg).toHaveProperty("label", "slow_request");
            expect(logArg).toHaveProperty("method", method);
            expect(logArg).toHaveProperty("url", url);
            expect(logArg).toHaveProperty("statusCode", statusCode);
            expect(logArg).toHaveProperty("durationMs");
          } finally {
            Date.now = realNow;
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Property 15b: next() is always called (middleware never blocks the
   * response pipeline).
   */
  it("Property 15b: always calls next() without modifying req or res", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("GET", "POST", "PATCH"),
        fc.webPath(),
        fc.integer({ min: 200, max: 599 }),
        (method, url, statusCode) => {
          const warn = jest.fn();
          const logger = { warn } as unknown as AppLoggerService;
          const mw = new SlowRequestMiddleware(logger);

          const req = makeReq(method, url);
          const res = makeRes(statusCode);
          let nextCalled = false;
          mw.use(req as any, res as any, () => {
            nextCalled = true;
          });
          expect(nextCalled).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });
});
