import type {
  NotificationTemplate,
  NotificationTemplateType,
} from "../schemas/notification-template.schema";

/**
 * Seed entry for a Phase 1 notification template.
 *
 * `locale` is always 'en' for Phase 1 — the SendEmailProcessor (task 26.4)
 * will look templates up by `(templateType, locale)` and fall back to 'en'
 * until additional locales are seeded.
 */
export interface SeedTemplate {
  type: NotificationTemplateType;
  locale: string;
  subject: string;
  htmlBody: string;
  textBody: string;
}

/**
 * Phase 1 notification template seeds (Task 26.2).
 *
 * Seven transactional templates, one per `(type, locale: 'en')` pair,
 * seeded idempotently by TemplateSeederService at module init
 * (Requirement 34.2). Bodies are Handlebars sources compiled at send time
 * by the SendEmailProcessor.
 *
 * Context keys supplied per template (documented so the enqueue paths in
 * tasks 21.5 / 23.4 / 26.3 and the SendEmailProcessor in task 26.4 stay
 * aligned with these seeds):
 *
 * - order_placed:      {{orderNumber}}, {{total}}, {{currency}}
 * - order_paid:         {{orderNumber}}
 * - order_shipped:      {{orderNumber}}
 * - payment_failed:     {{orderNumber}}
 * - refund_issued:     {{orderNumber}}, {{amount}}, {{currency}}
 * - guest_tracking:     {{orderNumber}}, {{trackingUrl}}
 * - low_stock_alert:   {{variantId}}, {{storeId}}, {{available}}, {{lowStockThreshold}}
 */
export const SEED_TEMPLATES: readonly SeedTemplate[] = [
  {
    type: "order_placed",
    locale: "en",
    subject: "Order {{orderNumber}} received",
    htmlBody:
      "<p>Thank you for your order.</p><p>Your order <strong>{{orderNumber}}</strong> has been received and is now pending payment confirmation.</p><p>Order total: {{total}} {{currency}}</p><p>We will email you again once payment is confirmed.</p>",
    textBody:
      "Thank you for your order.\n\nYour order {{orderNumber}} has been received and is now pending payment confirmation.\n\nOrder total: {{total}} {{currency}}\n\nWe will email you again once payment is confirmed.",
  },
  {
    type: "order_paid",
    locale: "en",
    subject: "Payment confirmed for order {{orderNumber}}",
    htmlBody:
      "<p>Your payment has been confirmed.</p><p>Order <strong>{{orderNumber}}</strong> is now being prepared for fulfilment.</p><p>We will notify you when your order ships.</p>",
    textBody:
      "Your payment has been confirmed.\n\nOrder {{orderNumber}} is now being prepared for fulfilment.\n\nWe will notify you when your order ships.",
  },
  {
    type: "order_shipped",
    locale: "en",
    subject: "Order {{orderNumber}} has shipped",
    htmlBody:
      "<p>Good news — your order is on its way.</p><p>Order <strong>{{orderNumber}}</strong> has shipped and is heading to your delivery address.</p><p>If you have any questions, just reply to this email.</p>",
    textBody:
      "Good news — your order is on its way.\n\nOrder {{orderNumber}} has shipped and is heading to your delivery address.\n\nIf you have any questions, just reply to this email.",
  },
  {
    type: "payment_failed",
    locale: "en",
    subject: "Payment failed for order {{orderNumber}}",
    htmlBody:
      "<p>We could not process the payment for your order.</p><p>Order <strong>{{orderNumber}}</strong> was not paid, and no further charges will be attempted.</p><p>You can place the order again whenever you are ready.</p>",
    textBody:
      "We could not process the payment for your order.\n\nOrder {{orderNumber}} was not paid, and no further charges will be attempted.\n\nYou can place the order again whenever you are ready.",
  },
  {
    type: "refund_issued",
    locale: "en",
    subject: "Refund issued for order {{orderNumber}}",
    htmlBody:
      "<p>A refund has been issued for your order.</p><p>Order <strong>{{orderNumber}}</strong>: refund amount {{amount}} {{currency}}.</p><p>Depending on your payment provider, funds may take a few business days to appear.</p>",
    textBody:
      "A refund has been issued for your order.\n\nOrder {{orderNumber}}: refund amount {{amount}} {{currency}}.\n\nDepending on your payment provider, funds may take a few business days to appear.",
  },
  {
    type: "guest_tracking",
    locale: "en",
    subject: "Track your order {{orderNumber}}",
    htmlBody:
      '<p>Thank you for shopping with us.</p><p>You can track order <strong>{{orderNumber}}</strong> any time using the link below:</p><p><a href="{{trackingUrl}}">{{trackingUrl}}</a></p><p>Keep this email — the link is the only way to access your guest order.</p>',
    textBody:
      "Thank you for shopping with us.\n\nYou can track order {{orderNumber}} any time using the link below:\n\n{{trackingUrl}}\n\nKeep this email — the link is the only way to access your guest order.",
  },
  {
    type: "low_stock_alert",
    locale: "en",
    subject: "Low stock alert: variant {{variantId}}",
    htmlBody:
      "<p>A variant has fallen to or below its low-stock threshold.</p><p>Variant: {{variantId}}</p><p>Store: {{storeId}}</p><p>Available: {{available}} (threshold: {{lowStockThreshold}})</p><p>Please review stock levels and receive new stock if needed.</p>",
    textBody:
      "A variant has fallen to or below its low-stock threshold.\n\nVariant: {{variantId}}\nStore: {{storeId}}\nAvailable: {{available}} (threshold: {{lowStockThreshold}})\n\nPlease review stock levels and receive new stock if needed.",
  },
] as const;

export const PHASE1_TEMPLATE_TYPES: readonly NotificationTemplateType[] = [
  "order_placed",
  "order_paid",
  "order_shipped",
  "payment_failed",
  "refund_issued",
  "guest_tracking",
  "low_stock_alert",
];

/**
 * Compile-time guard: the seed list must satisfy the shape of the persisted
 * NotificationTemplate document (minus timestamps) for every entry.
 */
const _shapeCheck: NotificationTemplate[] = SEED_TEMPLATES.map((t) => ({
  type: t.type,
  locale: t.locale,
  subject: t.subject,
  htmlBody: t.htmlBody,
  textBody: t.textBody,
}));
void _shapeCheck;
