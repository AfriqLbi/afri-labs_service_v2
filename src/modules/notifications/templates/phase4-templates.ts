import type {
  NotificationTemplateType,
} from "../schemas/notification-template.schema";
import type { SeedTemplate } from "./phase1-templates";

/**
 * Phase 4 notification template seeds (Task 16.2).
 *
 * Five templates for locale 'en', seeded idempotently by
 * TemplateSeederService (Requirements 53.2–53.7). Context keys per template:
 *
 * - newsletter_campaign:  {{campaignName}}, {{recipientName}},
 *                         {{previewText}}, {{unsubscribeUrl}}
 * - referral_joined:      {{referrerName}}, {{referredName}}, {{joinDate}}
 * - loyalty_tier_upgrade: {{customerName}}, {{oldTier}}, {{newTier}},
 *                         {{pointsBalance}}
 * - expense_approved:     {{expenseCategory}}, {{amount}}, {{currency}},
 *                         {{approvedAt}}
 * - report_ready:         {{reportType}}, {{downloadUrl}}, {{completedAt}}
 */
export const PHASE4_TEMPLATE_TYPES: readonly NotificationTemplateType[] = [
  "newsletter_campaign",
  "referral_joined",
  "loyalty_tier_upgrade",
  "expense_approved",
  "report_ready",
];

export const PHASE4_SEED_TEMPLATES: readonly SeedTemplate[] = [
  {
    type: "newsletter_campaign",
    locale: "en",
    subject: "{{campaignName}} — from Labi",
    htmlBody:
      "<h2>{{campaignName}}</h2><p>{{previewText}}</p><p>Hello {{recipientName}},</p><p>You are receiving this email because you subscribed to Labi updates.</p><p><a href=\"{{unsubscribeUrl}}\">Unsubscribe</a></p>",
    textBody:
      "{{campaignName}}\n{{previewText}}\n\nHello {{recipientName}},\n\nYou are receiving this email because you subscribed to Labi updates.\n\nUnsubscribe: {{unsubscribeUrl}}",
  },
  {
    type: "referral_joined",
    locale: "en",
    subject: "Your referral joined Labi",
    htmlBody:
      "<p>Hello {{referrerName}},</p><p>{{referredName}} joined Labi on {{joinDate}} using your referral code. Reward points have been credited to both accounts.</p>",
    textBody:
      "Hello {{referrerName}},\n\n{{referredName}} joined Labi on {{joinDate}} using your referral code. Reward points have been credited to both accounts.",
  },
  {
    type: "loyalty_tier_upgrade",
    locale: "en",
    subject: "You reached a new Labi tier: {{newTier}}",
    htmlBody:
      "<p>Hello {{customerName}},</p><p>Congratulations — you moved from {{oldTier}} to {{newTier}}. Your current balance is {{pointsBalance}} points.</p>",
    textBody:
      "Hello {{customerName}},\n\nCongratulations — you moved from {{oldTier}} to {{newTier}}. Your current balance is {{pointsBalance}} points.",
  },
  {
    type: "expense_approved",
    locale: "en",
    subject: "Expense approved",
    htmlBody:
      "<p>Your expense for {{expenseCategory}} ({{amount}} {{currency}}) was approved on {{approvedAt}}.</p>",
    textBody:
      "Your expense for {{expenseCategory}} ({{amount}} {{currency}}) was approved on {{approvedAt}}.",
  },
  {
    type: "report_ready",
    locale: "en",
    subject: "Your {{reportType}} report is ready",
    htmlBody:
      "<p>The {{reportType}} report you requested completed on {{completedAt}}.</p><p><a href=\"{{downloadUrl}}\">Download the CSV</a></p>",
    textBody:
      "The {{reportType}} report you requested completed on {{completedAt}}.\n\nDownload the CSV: {{downloadUrl}}",
  },
];
