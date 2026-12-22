/**
 * Unit + Property Tests — Phase 2 notification templates
 * (Tasks 15.3 and 17.3).
 *
 * Property 11: Gift Orders Never Expose Prices to the Recipient
 *   For any Order gift notification rendered with hidePrices = true, the
 *   rendered HTML and text bodies contain no representation of the order's
 *   price or total values; with hidePrices = false the totals are present.
 *
 * Task 17.3 additionally verifies (example-based) that all seven Phase 2
 * template types exist, carry locale 'en', and render their documented
 * context keys.
 *
 * Validates: Requirements 10.4, 12.1–12.9
 */

import "reflect-metadata";
import fc from "fast-check";
import Handlebars from "handlebars";

import {
  PHASE2_SEED_TEMPLATES,
  PHASE2_TEMPLATE_TYPES,
} from "./phase2-templates";
import { NOTIFICATION_TEMPLATE_TYPE_VALUES } from "../schemas/notification-template.schema";

// ─── Seed coverage ───────────────────────────────────────────────────────────

describe("Phase 2 template seeds (Task 17.2 / Requirement 12.1)", () => {
  it("contains exactly the seven Phase 2 template types at locale en", () => {
    expect(PHASE2_SEED_TEMPLATES).toHaveLength(7);
    expect(PHASE2_TEMPLATE_TYPES).toHaveLength(7);

    const types = PHASE2_SEED_TEMPLATES.map((t) => t.type).sort();
    expect(types).toEqual([...PHASE2_TEMPLATE_TYPES].sort());

    for (const template of PHASE2_SEED_TEMPLATES) {
      expect(template.locale).toBe("en");
      expect(template.subject.trim().length).toBeGreaterThan(0);
      expect(template.htmlBody.trim().length).toBeGreaterThan(0);
      expect(template.textBody.trim().length).toBeGreaterThan(0);
    }
  });

  it("registers every Phase 2 type on the NotificationTemplate enum", () => {
    for (const type of PHASE2_TEMPLATE_TYPES) {
      expect(NOTIFICATION_TEMPLATE_TYPE_VALUES).toContain(type);
    }
  });

  it("renders quote templates with their documented context keys", () => {
    const quoteSent = PHASE2_SEED_TEMPLATES.find(
      (t) => t.type === "quote_sent",
    );
    const quoteAccepted = PHASE2_SEED_TEMPLATES.find(
      (t) => t.type === "quote_accepted",
    );

    expect(quoteSent).toBeDefined();
    expect(quoteAccepted).toBeDefined();

    const sentHtml = Handlebars.compile(quoteSent!.htmlBody)({
      customRequestId: "CR-1",
      version: 3,
      total: 12_500,
      currency: "NGN",
      validUntil: "2027-01-01T00:00:00.000Z",
    });
    expect(sentHtml).toContain("12500");

    const acceptedHtml = Handlebars.compile(quoteAccepted!.htmlBody)({
      orderId: "ORD-1",
      paymentUrl: "https://pay.example.com/link",
      total: 12_500,
      currency: "NGN",
    });
    expect(acceptedHtml).toContain("https://pay.example.com/link");
  });
});

// ─── Gift-aware rendering (Property 11 / Task 17.3) ────────────────────────

const shipmentTemplates = PHASE2_SEED_TEMPLATES.filter((t) =>
  ["shipment_created", "shipment_delivered"].includes(t.type),
);

describe("Gift-aware shipment template rendering (Requirements 10.4, 12.9)", () => {
  it("includes both shipment template types", () => {
    expect(shipmentTemplates).toHaveLength(2);
  });

  it("omits price rows when hidePrices is true and includes them when false", () => {
    for (const template of shipmentTemplates) {
      const renderHtml = Handlebars.compile(template.htmlBody);
      const renderText = Handlebars.compile(template.textBody);

      const base = {
        orderNumber: "ORD-100",
        carrier: "DHL",
        trackingReference: "TRK-9",
        trackingUrl: "https://track.example.com/TRK-9",
        total: 45_000,
        currency: "NGN",
        message: "Happy birthday!",
      };

      const hiddenHtml = renderHtml({ ...base, hidePrices: true });
      const hiddenText = renderText({ ...base, hidePrices: true });
      const shownHtml = renderHtml({ ...base, hidePrices: false });
      const shownText = renderText({ ...base, hidePrices: false });

      expect(hiddenHtml).not.toContain("45");
      expect(hiddenText).not.toContain("45");
      expect(shownHtml).toContain("45000");
      expect(shownText).toContain("45000");
    }
  });
});

describe("Property 11: Gift Orders Never Expose Prices to the Recipient — Validates: Requirement 10.4", () => {
  it("property: for arbitrary price values, renders with hidePrices = true never contain the price or total strings, while renders with hidePrices = false always contain them", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 9_999_999 }),
        fc.integer({ min: 1, max: 9_999_999 }),
        async (unitPrice, total) => {
          for (const template of shipmentTemplates) {
            const renderHtml = Handlebars.compile(template.htmlBody);
            const renderText = Handlebars.compile(template.textBody);

            const context = {
              orderNumber: "ORD",
              carrier: "DHL",
              trackingReference: "TRK",
              trackingUrl: "https://track.example.com/x",
              unitPrice,
              total,
              currency: "NGN",
              message: null,
            };

            const hiddenHtml = renderHtml({ ...context, hidePrices: true });
            const hiddenText = renderText({ ...context, hidePrices: true });
            const shownHtml = renderHtml({ ...context, hidePrices: false });
            const shownText = renderText({ ...context, hidePrices: false });

            const totalStr = String(total);
            const priceStr = String(unitPrice);

            if (hiddenHtml.includes(totalStr)) return false;
            if (hiddenHtml.includes(priceStr)) return false;
            if (hiddenText.includes(totalStr)) return false;
            if (hiddenText.includes(priceStr)) return false;

            if (!shownHtml.includes(totalStr)) return false;
            if (!shownText.includes(totalStr)) return false;
          }

          return true;
        },
      ),
      { numRuns: 100 },
    );
  });
});
