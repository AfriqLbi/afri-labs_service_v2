export const QUEUE_NAMES = {
  NOTIFICATIONS: "notifications",
  PAYMENTS: "payments",
  INVENTORY: "inventory",
  AUDIT: "audit",
  FX: "fx",
  QUOTES: "quotes",
  PRODUCTION: "production",
  SALES_EVENTS: "sales-events",
  RECONCILIATION: "reconciliation",
  // Phase 4
  CAMPAIGNS: "campaigns",
  REPORTS: "reports",
} as const;
export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];
