/**
 * Notifications Schema Unit Tests
 *
 * Covers schema-level guarantees for Task 26.1:
 *  - All required paths defined per design.md §NotificationTemplate,
 *    §MessageLog, and §ConsentRecord (Requirements 34.1, 35.3, 36.3)
 *  - Unique compound { type, locale } template index
 *  - MessageLog append-only behaviour: timestamps disabled, explicit
 *    createdAt, no updatedAt path (Requirement 35.3)
 *  - Unique idempotencyKey index on MessageLog (Requirement 35.2 foundation)
 *  - storeId / countryId / recipientEmail indexes (Requirements 38.1, 38.2)
 *  - ConsentRecord userId / guestEmail indexes (Requirement 36.3)
 *  - Exported enum value arrays match the design.md canonical lists
 *
 * Validates: Requirements 34.1, 35.3, 36.3, 38.1, 38.2
 */

import mongoose, { Schema } from "mongoose";
import {
  NotificationTemplateSchema,
  NOTIFICATION_TEMPLATE_TYPE_VALUES,
} from "./notification-template.schema";
import {
  MessageLogSchema,
  MESSAGE_LOG_STATUS_VALUES,
} from "./message-log.schema";
import {
  ConsentRecordSchema,
  CONSENT_SOURCE_VALUES,
} from "./consent-record.schema";

type IndexDef = [Record<string, number>, Record<string, unknown>];

function indexesOf(schema: Schema): IndexDef[] {
  return schema.indexes() as IndexDef[];
}

function hasIndex(
  schema: Schema,
  fields: Record<string, number>,
  opts: Record<string, unknown> = {},
): boolean {
  return indexesOf(schema).some(
    ([f, o]) =>
      JSON.stringify(f) === JSON.stringify(fields) &&
      Object.entries(opts).every(([k, v]) => o[k] === v),
  );
}

describe("Notifications schemas (Task 26.1)", () => {
  describe("NotificationTemplate", () => {
    it("defines every field from Requirement 34.1", () => {
      for (const p of [
        "type",
        "locale",
        "subject",
        "htmlBody",
        "textBody",
      ]) {
        expect(NotificationTemplateSchema.path(p)).toBeDefined();
      }
      expect(NotificationTemplateSchema.path("type")).toMatchObject({
        options: expect.objectContaining({
          enum: NOTIFICATION_TEMPLATE_TYPE_VALUES as unknown as string[],
        }),
      });
      expect(NotificationTemplateSchema.options.timestamps).toBeTruthy();
    });

    it("enforces unique { type, locale } (Requirement 34.1)", () => {
      expect(
        hasIndex(
          NotificationTemplateSchema,
          { type: 1, locale: 1 },
          { unique: true },
        ),
      ).toBe(true);
    });

    it("exports the design.md canonical template type list", () => {
      expect([...NOTIFICATION_TEMPLATE_TYPE_VALUES]).toEqual(
        expect.arrayContaining([
          "order_placed",
          "order_paid",
          "order_shipped",
          "payment_failed",
          "refund_issued",
          "guest_tracking",
          "low_stock_alert",
        ]),
      );
    });
  });

  describe("MessageLog", () => {
    it("is append-only: timestamps disabled and no updatedAt path", () => {
      expect(MessageLogSchema.options.timestamps).toBeFalsy();
      expect(MessageLogSchema.path("updatedAt")).toBeUndefined();
      expect(MessageLogSchema.path("createdAt")).toBeDefined();
    });

    it("defines every field from Requirement 35.3", () => {
      for (const p of [
        "notificationJobId",
        "storeId",
        "countryId",
        "recipientEmail",
        "templateType",
        "resendMessageId",
        "status",
        "idempotencyKey",
        "sentAt",
        "deliveredAt",
        "createdAt",
      ]) {
        expect(MessageLogSchema.path(p)).toBeDefined();
      }
      expect(MessageLogSchema.path("status")).toMatchObject({
        options: expect.objectContaining({
          enum: MESSAGE_LOG_STATUS_VALUES as unknown as string[],
          default: "queued",
        }),
      });
    });

    it("exports the design.md canonical status list", () => {
      expect([...MESSAGE_LOG_STATUS_VALUES]).toEqual(
        expect.arrayContaining([
          "queued",
          "sent",
          "delivered",
          "bounced",
          "complained",
          "failed",
        ]),
      );
      expect(MESSAGE_LOG_STATUS_VALUES).toHaveLength(6);
    });

    it("enforces unique idempotencyKey and declares lookup indexes (Req 35.3, 38.2)", () => {
      expect(
        hasIndex(MessageLogSchema, { idempotencyKey: 1 }, { unique: true }),
      ).toBe(true);
      expect(hasIndex(MessageLogSchema, { storeId: 1 })).toBe(true);
      expect(hasIndex(MessageLogSchema, { countryId: 1 })).toBe(true);
      expect(hasIndex(MessageLogSchema, { recipientEmail: 1 })).toBe(true);
    });

    it("round-trips required fields through a compiled model", () => {
      const ModelName = `MessageLogSpec_${Date.now()}_${Math.floor(
        Math.random() * 1e6,
      )}`;
      const MessageLogModel = mongoose.model(ModelName, MessageLogSchema);

      const doc = new MessageLogModel({
        notificationJobId: "job-1",
        recipientEmail: "Guest@Example.com",
        templateType: "order_placed",
        idempotencyKey: "order-1:order_placed",
      });

      expect(doc.status).toBe("queued");
      expect(doc.resendMessageId).toBeNull();
      expect(doc.sentAt).toBeNull();
      expect(doc.deliveredAt).toBeNull();
      expect(doc.createdAt).toBeInstanceOf(Date);
      // Emails are normalised to lowercase before persistence.
      expect(doc.recipientEmail).toBe("guest@example.com");
      expect(doc.toObject()).not.toHaveProperty("updatedAt");
    });
  });

  describe("ConsentRecord", () => {
    it("defines the fields and source enum from Requirement 36.3", () => {
      for (const p of [
        "userId",
        "guestEmail",
        "marketingConsent",
        "source",
        "consentedAt",
        "revokedAt",
        "createdAt",
        "updatedAt",
      ]) {
        expect(ConsentRecordSchema.path(p)).toBeDefined();
      }
      expect(ConsentRecordSchema.path("source")).toMatchObject({
        options: expect.objectContaining({
          enum: CONSENT_SOURCE_VALUES as unknown as string[],
        }),
      });
      expect(ConsentRecordSchema.path("marketingConsent")).toMatchObject({
        options: expect.objectContaining({ default: false }),
      });
      expect(ConsentRecordSchema.path("revokedAt")).toMatchObject({
        options: expect.objectContaining({ default: null }),
      });
    });

    it("declares userId and guestEmail indexes (Requirement 36.3)", () => {
      expect(hasIndex(ConsentRecordSchema, { userId: 1 })).toBe(true);
      expect(hasIndex(ConsentRecordSchema, { guestEmail: 1 })).toBe(true);
    });

    it("exports the design.md canonical consent source list", () => {
      expect([...CONSENT_SOURCE_VALUES]).toEqual(
        expect.arrayContaining([
          "registration",
          "checkout",
          "preference_centre",
        ]),
      );
      expect(CONSENT_SOURCE_VALUES).toHaveLength(3);
    });
  });
});
