/**
 * Template seeding unit tests (Task 26.2)
 *
 * Verifies:
 *  - SEED_TEMPLATES covers exactly the seven Phase 1 template types, each
 *    with locale 'en' and non-empty subject/htmlBody/textBody
 *    (Requirement 34.2)
 *  - Bodies are plain double-brace Handlebars: every body contains at
 *    least one {{...}} interpolation and no {{{ triple-brace escapes
 *  - TemplateSeederService upserts each template exactly once with the
 *    { type, locale } filter, $set payload, and { upsert: true, new: true }
 *    options, for repeated (arbitrarily ordered) seed runs
 *  - A failed upsert is logged and swallowed while remaining templates
 *    are still attempted (seed failures never crash startup)
 *  - Every subject/htmlBody/textBody compiles and renders with the
 *    `handlebars` package against a representative context object
 *    containing all documented context keys — proving the seeds are valid
 *    Handlebars
 *
 * The Mongoose model dependency is stubbed with a plain object implementing
 * only findOneAndUpdate — no database connection is required for these
 * behaviours.
 *
 * Validates: Requirements 34.2
 */

import { Logger } from "@nestjs/common";
import Handlebars from "handlebars";
import { SEED_TEMPLATES, PHASE1_TEMPLATE_TYPES } from "./phase1-templates";
import {
  PHASE2_SEED_TEMPLATES,
  PHASE2_TEMPLATE_TYPES,
} from "./phase2-templates";
import {
  PHASE4_SEED_TEMPLATES,
  PHASE4_TEMPLATE_TYPES,
} from "./phase4-templates";
import { TemplateSeederService } from "./seed-templates.service";

/** Combined seed universe the seeder persists (Phase 1 + Phase 2). */
const ALL_SEED_TEMPLATES = [
  ...SEED_TEMPLATES,
  ...PHASE2_SEED_TEMPLATES,
  ...PHASE4_SEED_TEMPLATES,
];

/**
 * Representative context superset: every documented context key across the
 * seven templates. Rendering every template with this object proves none of
 * the seeds reference a context key the enqueue paths will not supply.
 */
const REPRESENTATIVE_CONTEXT = {
  orderNumber: "LAG-20240115-0001",
  total: 150000,
  currency: "NGN",
  amount: 75000,
  trackingUrl: "https://shop.labi.ng/track?token=abc123",
  variantId: "64b1f0c2a1d4e5f6a7b8c9d0",
  storeId: "64b1f0c2a1d4e5f6a7b8c9d1",
  available: 2,
  lowStockThreshold: 5,
};

/** Interpolation tokens referenced anywhere in a Handlebars source. */
function tokensOf(source: string): string[] {
  return [...source.matchAll(/\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g)].map(
    (m) => m[1],
  );
}

interface ModelCall {
  filter: Record<string, unknown>;
  update: Record<string, Record<string, unknown>>;
  options: Record<string, unknown>;
}

function buildService(overrides?: {
  findOneAndUpdate?: (
    filter: Record<string, unknown>,
  ) => Promise<unknown> | unknown;
}): {
  service: TemplateSeederService;
  calls: ModelCall[];
} {
  const calls: ModelCall[] = [];
  const modelStub = {
    findOneAndUpdate(
      filter: Record<string, unknown>,
      update: Record<string, Record<string, unknown>>,
      options: Record<string, unknown>,
    ): Promise<unknown> | unknown {
      calls.push({ filter, update, options });
      return overrides?.findOneAndUpdate?.(filter) ?? Promise.resolve({});
    },
  };
  const service = new TemplateSeederService(modelStub as unknown as never);
  return { service, calls };
}

describe("Phase 1 notification template seeds (Task 26.2)", () => {
  it("contains exactly the seven Phase 1 types with locale 'en'", () => {
    expect(PHASE4_SEED_TEMPLATES).toHaveLength(5);
    const phase4Types = PHASE4_SEED_TEMPLATES.map((t) => t.type).sort();
    expect(phase4Types).toEqual([...PHASE4_TEMPLATE_TYPES].sort());
    for (const t of PHASE4_SEED_TEMPLATES) {
      expect(t.locale).toBe("en");
      expect(t.subject.length).toBeGreaterThan(0);
      expect(t.htmlBody).toMatch(/\{\{/);
      expect(t.textBody).toMatch(/\{\{/);
    }
    expect(SEED_TEMPLATES).toHaveLength(7);
    const types = SEED_TEMPLATES.map((t) => t.type).sort();
    expect(types).toEqual([...PHASE1_TEMPLATE_TYPES].sort());
    for (const t of SEED_TEMPLATES) {
      expect(t.locale).toBe("en");
    }
  });

  it("contains exactly the seven Phase 2 types with locale 'en' (Task 17.2)", () => {
    expect(PHASE2_SEED_TEMPLATES).toHaveLength(7);
    const types = PHASE2_SEED_TEMPLATES.map((t) => t.type).sort();
    expect(types).toEqual([...PHASE2_TEMPLATE_TYPES].sort());
    for (const t of PHASE2_SEED_TEMPLATES) {
      expect(t.locale).toBe("en");
    }
  });

  it("defines non-empty subject, htmlBody, and textBody for every template", () => {
    for (const t of SEED_TEMPLATES) {
      expect(t.subject.length).toBeGreaterThan(0);
      expect(t.htmlBody.length).toBeGreaterThan(0);
      expect(t.textBody.length).toBeGreaterThan(0);
    }
  });

  it("uses double-brace interpolation in every body and never triple braces", () => {
    for (const t of SEED_TEMPLATES) {
      for (const body of [t.htmlBody, t.textBody]) {
        expect(body).toMatch(/\{\{\s*[a-zA-Z][a-zA-Z0-9_]*\s*\}\}/);
        expect(body).not.toContain("{{{");
      }
    }
  });

  it("references only documented context keys across all seeds", () => {
    const allowed = new Set(Object.keys(REPRESENTATIVE_CONTEXT));
    for (const t of SEED_TEMPLATES) {
      const tokens = [
        ...tokensOf(t.subject),
        ...tokensOf(t.htmlBody),
        ...tokensOf(t.textBody),
      ];
      // Every template interpolates at least one context key.
      expect(tokens.length).toBeGreaterThan(0);
      for (const token of tokens) {
        expect(allowed.has(token)).toBe(true);
      }
    }
  });

  it("compiles and renders every htmlBody and textBody with Handlebars", () => {
    for (const t of SEED_TEMPLATES) {
      for (const source of [t.htmlBody, t.textBody]) {
        const render = Handlebars.compile(source);
        const output = render(REPRESENTATIVE_CONTEXT);
        expect(output.length).toBeGreaterThan(0);
        // Fully resolved — no leftover placeholders.
        expect(output).not.toMatch(/\{\{\s*[a-zA-Z][a-zA-Z0-9_]*\s*\}\}/);
      }
      const subject = Handlebars.compile(t.subject)(REPRESENTATIVE_CONTEXT);
      expect(subject).not.toContain("{{");
    }
  });

  it("interpolates each seed's own documented context key set", () => {
    const perTypeContext: Record<string, Record<string, unknown>> = {
      order_placed: { orderNumber: "ORD-1", total: 100, currency: "NGN" },
      order_paid: { orderNumber: "ORD-2" },
      order_shipped: { orderNumber: "ORD-3" },
      payment_failed: { orderNumber: "ORD-4" },
      refund_issued: { orderNumber: "ORD-5", amount: 500, currency: "NGN" },
      guest_tracking: {
        orderNumber: "ORD-6",
        trackingUrl: "https://example.test/track",
      },
      low_stock_alert: {
        variantId: "v1",
        storeId: "s1",
        available: 0,
        lowStockThreshold: 3,
      },
    };

    for (const t of SEED_TEMPLATES) {
      const ctx = perTypeContext[t.type];
      expect(ctx).toBeDefined();
      for (const source of [t.htmlBody, t.textBody]) {
        const output = Handlebars.compile(source)(ctx);
        expect(output).not.toMatch(/\{\{\s*[a-zA-Z][a-zA-Z0-9_]*\s*\}\}/);
      }
    }
  });
});

describe("TemplateSeederService (Task 26.2)", () => {
  it("upserts each template once with the documented filter, $set payload, and options", async () => {
    const { service, calls } = buildService();
    await service.seed();

    expect(calls).toHaveLength(ALL_SEED_TEMPLATES.length);

    const seenTypes: string[] = [];
    for (const call of calls) {
      expect(Object.keys(call.filter).sort()).toEqual(["locale", "type"]);
      expect(call.filter.locale).toBe("en");
      seenTypes.push(String(call.filter.type));

      expect(Object.keys(call.update)).toEqual(["$set"]);
      expect(Object.keys(call.update.$set ?? {}).sort()).toEqual([
        "htmlBody",
        "subject",
        "textBody",
      ]);
      const seed = ALL_SEED_TEMPLATES.find((t) => t.type === call.filter.type);
      expect(seed).toBeDefined();
      expect(call.update.$set?.subject).toBe(seed?.subject);
      expect(call.update.$set?.htmlBody).toBe(seed?.htmlBody);
      expect(call.update.$set?.textBody).toBe(seed?.textBody);

      expect(call.options).toEqual({ upsert: true, new: true });
    }

    // One upsert per template type, no duplicates.
    expect(seenTypes.sort()).toEqual(
      ALL_SEED_TEMPLATES.map((t) => t.type).sort(),
    );
  });

  it("performs exactly one call per template type across repeated seed runs", async () => {
    // The service iterates the exported seed array; running it repeatedly
    // (fresh stub per run) must always yield exactly one upsert per type —
    // order-independent because each call is keyed solely by { type, locale }.
    for (let run = 0; run < 3; run += 1) {
      const { service, calls } = buildService();
      await service.seed();

      const counts = new Map<string, number>();
      for (const call of calls) {
        const type = String(call.filter.type);
        counts.set(type, (counts.get(type) ?? 0) + 1);
      }
      expect(counts.size).toBe(ALL_SEED_TEMPLATES.length);
      for (const t of ALL_SEED_TEMPLATES) {
        expect(counts.get(t.type)).toBe(1);
      }
    }
  });

  it("swallows a failed upsert and still attempts the remaining templates", async () => {
    const errorSpy = jest
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);

    const failingTypes = new Set(["order_paid", "guest_tracking"]);
    const { service, calls } = buildService({
      findOneAndUpdate: (filter) =>
        failingTypes.has(String(filter.type))
          ? Promise.reject(new Error("simulated upsert failure"))
          : Promise.resolve({}),
    });

    const result = await service.seed();

    // Every template was still attempted, failures included.
    expect(calls).toHaveLength(ALL_SEED_TEMPLATES.length);
    expect(result).toEqual({
      attempted: ALL_SEED_TEMPLATES.length,
      succeeded: ALL_SEED_TEMPLATES.length - failingTypes.size,
    });
    expect(errorSpy).toHaveBeenCalledTimes(failingTypes.size);

    errorSpy.mockRestore();
  });

  it("onModuleInit delegates to seed()", async () => {
    const { service } = buildService();
    const seedSpy = jest.spyOn(service, "seed").mockResolvedValue({
      attempted: ALL_SEED_TEMPLATES.length,
      succeeded: ALL_SEED_TEMPLATES.length,
    });
    await service.onModuleInit();
    expect(seedSpy).toHaveBeenCalledTimes(1);
    seedSpy.mockRestore();
  });
});
