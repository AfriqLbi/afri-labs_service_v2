import type {
  NotificationTemplate,
  NotificationTemplateType,
} from "../schemas/notification-template.schema";
import type { SeedTemplate } from "./phase1-templates";

/**
 * Phase 2 notification template seeds (Task 17.2).
 *
 * Seven transactional templates, one per `(type, locale: 'en')` pair, seeded
 * idempotently by TemplateSeederService alongside the Phase 1 set
 * (Requirements 12.1–12.9).
 *
 * Context keys supplied per template (kept aligned with the enqueue paths in
 * QuotesService, ProductionService, ShipmentService, and ReturnsService):
 *
 * - quote_sent:          {{customRequestId}}, {{quoteId}}, {{version}},
 *                        {{total}}, {{currency}}, {{validUntil}}
 * - quote_accepted:      {{orderId}}, {{paymentUrl}}, {{total}}, {{currency}}
 * - production_started: {{orderId}}, {{jobId}}
 * - shipment_created:    {{orderNumber}}, {{trackingReference}}, {{trackingUrl}},
 *                        {{hidePrices}} gift-aware price suppression
 * - shipment_delivered:  {{orderNumber}}, {{hidePrices}} gift-aware suppression
 * - return_requested:    {{orderId}}, {{summaryLine}}
 * - return_resolved:     {{orderId}}, {{resolvedAs}}, {{summaryLine}}
 *
 * Gift-aware rendering (Requirements 10.4, 12.9 / Property 11): the two
 * shipment templates wrap their price row in `{{#unless hidePrices}}` blocks,
 * so a render whose data context carries `hidePrices: true` produces HTML and
 * text bodies that contain no price or total values at all.
 */
export const PHASE2_SEED_TEMPLATES: readonly SeedTemplate[] = [
  {
    type: "quote_sent",
    locale: "en",
    subject: "Your quote for request {{customRequestId}} (version {{version}})",
    htmlBody:
      "<p>Thank you for your bespoke request.</p><p>We have prepared quote version {{version}} for your request {{customRequestId}}.</p><p>Quote total: {{total}} {{currency}}</p><p>This quote is valid until {{validUntil}}. Reply or follow the acceptance link in your account to accept it.</p>",
    textBody:
      "Thank you for your bespoke request.\n\nWe have prepared quote version {{version}} for your request {{customRequestId}}.\n\nQuote total: {{total}} {{currency}}\nThis quote is valid until {{validUntil}}. Reply or follow the acceptance link in your account to accept it.",
  },
  {
    type: "quote_accepted",
    locale: "en",
    subject: "Quote accepted — complete your payment",
    htmlBody:
      "<p>Thank you for accepting our quote.</p><p>Your order {{orderId}} has been created from the accepted quote.</p><p>Order total: {{total}} {{currency}}</p><p>Complete your payment here: <a href=\"{{paymentUrl}}\">{{paymentUrl}}</a></p>",
    textBody:
      "Thank you for accepting our quote.\n\nYour order {{orderId}} has been created from the accepted quote.\n\nOrder total: {{total}} {{currency}}\nComplete your payment here: {{paymentUrl}}",
  },
  {
    type: "production_started",
    locale: "en",
    subject: "Production has started on your order",
    htmlBody:
      "<p>Good news — payment is confirmed and production has started.</p><p>Production job {{jobId}} is now underway for order {{orderId}}. We will notify you again when it passes quality control.</p>",
    textBody:
      "Good news — payment is confirmed and production has started.\n\nProduction job {{jobId}} is now underway for order {{orderId}}. We will notify you again when it passes quality control.",
  },
  {
    type: "shipment_created",
    locale: "en",
    subject: "Order {{orderNumber}} has shipped",
    htmlBody:
      "<p>Your order <strong>{{orderNumber}}</strong> has shipped.</p><p>Carrier: {{carrier}}</p><p>Tracking reference: {{trackingReference}}</p><p>Track it any time: <a href=\"{{trackingUrl}}\">{{trackingUrl}}</a></p>{{#unless hidePrices}}<p>Order total: {{total}} {{currency}}</p>{{/unless}}{{#if message}}<p>A note from the sender: {{message}}</p>{{/if}}",
    textBody:
      "Your order {{orderNumber}} has shipped.\n\nCarrier: {{carrier}}\nTracking reference: {{trackingReference}}\nTrack it any time: {{trackingUrl}}\n{{#unless hidePrices}}Order total: {{total}} {{currency}}\n{{/unless}}{{#if message}}A note from the sender: {{message}}\n{{/if}}",
  },
  {
    type: "shipment_delivered",
    locale: "en",
    subject: "Order {{orderNumber}} delivered",
    htmlBody:
      "<p>Your order <strong>{{orderNumber}}</strong> has been delivered.</p><p>We hope everything arrived exactly as expected. If anything is wrong, open a support ticket and we will make it right.</p>{{#unless hidePrices}}<p>Order total: {{total}} {{currency}}</p>{{/unless}}{{#if message}}<p>A note from the sender: {{message}}</p>{{/if}}",
    textBody:
      "Your order {{orderNumber}} has been delivered.\n\nWe hope everything arrived exactly as expected. If anything is wrong, open a support ticket and we will make it right.\n{{#unless hidePrices}}Order total: {{total}} {{currency}}\n{{/unless}}{{#if message}}A note from the sender: {{message}}\n{{/if}}",
  },
  {
    type: "return_requested",
    locale: "en",
    subject: "We received your return request",
    htmlBody:
      "<p>We have received your return request for order {{orderId}}.</p><p>{{summaryLine}}</p><p>We will email you again once the returned items have been inspected and resolved.</p>",
    textBody:
      "We have received your return request for order {{orderId}}.\n\n{{summaryLine}}\n\nWe will email you again once the returned items have been inspected and resolved.",
  },
  {
    type: "return_resolved",
    locale: "en",
    subject: "Your return has been resolved",
    htmlBody:
      "<p>Your return request for order {{orderId}} has been resolved.</p><p>Outcome: {{resolvedAs}}.</p><p>{{summaryLine}}</p>",
    textBody:
      "Your return request for order {{orderId}} has been resolved.\n\nOutcome: {{resolvedAs}}.\n\n{{summaryLine}}",
  },
] as const;

export const PHASE2_TEMPLATE_TYPES: readonly NotificationTemplateType[] = [
  "quote_sent",
  "quote_accepted",
  "production_started",
  "shipment_created",
  "shipment_delivered",
  "return_requested",
  "return_resolved",
];

/**
 * Compile-time guard: the Phase 2 seed list must satisfy the persisted
 * NotificationTemplate document shape (minus timestamps) for every entry.
 */
const _phase2ShapeCheck: NotificationTemplate[] = PHASE2_SEED_TEMPLATES.map(
  (t) => ({
    type: t.type,
    locale: t.locale,
    subject: t.subject,
    htmlBody: t.htmlBody,
    textBody: t.textBody,
  }),
);
void _phase2ShapeCheck;
