/**
 * Feature: labi-backend-phase4
 * Property 14: Cache Consistency — after a miss populates the cache, a read
 * within TTL returns identical data; after invalidation the next read misses
 * and re-reads the source.
 * Validates: Requirements 51.1, 51.2, 51.3
 */
import * as fc from "fast-check";
import { CatalogueCacheService, cacheKey } from "./catalogue-cache.service";

function fakeRedis() {
  const store = new Map<string, string>();
  return {
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string) => {
      store.set(k, v);
    },
    del: async (k: string) => {
      store.delete(k);
    },
  };
}

function makeService(client: any): CatalogueCacheService {
  return new CatalogueCacheService(
    undefined as any,
    { warn: () => undefined } as any,
    client,
  );
}

describe("CatalogueCacheService properties", () => {
  it("Property 14: set/get round-trip preserves payload exactly; delete forces miss", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 12 }),
        fc.string({ minLength: 1, maxLength: 12 }),
        fc.record({
          id: fc.integer({ min: 0, max: 1000 }),
          name: fc.string({ minLength: 0, maxLength: 12 }),
          nested: fc.record({ ok: fc.boolean() }),
        }),
        async (storeId, slug, payload) => {
          const redis = fakeRedis();
          const svc = makeService(redis);

          // Miss before populate
          expect(await svc.get(storeId, slug)).toBeNull();

          // Populate then read → identical payload
          await svc.set(storeId, slug, payload);
          const hit = await svc.get(storeId, slug);
          expect(hit).toEqual(payload);

          // Invalidation forces the next read to miss
          await svc.invalidate(storeId, slug);
          expect(await svc.get(storeId, slug)).toBeNull();

          // Key format check
          expect(cacheKey(storeId, slug)).toBe(`product:${storeId}:${slug}`);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("swallows redis failures and returns null", async () => {
    const broken = {
      get: async () => {
        throw new Error("down");
      },
      set: async () => {
        throw new Error("down");
      },
      del: async () => {
        throw new Error("down");
      },
    };
    const svc = makeService(broken);
    await expect(svc.get("s", "sl")).resolves.toBeNull();
    await expect(svc.set("s", "sl", { a: 1 })).resolves.toBeUndefined();
    await expect(svc.invalidate("s", "sl")).resolves.toBeUndefined();
  });
});
