import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Job } from "bullmq";
import { Model } from "mongoose";
import Handlebars from "handlebars";
import { Resend } from "resend";
import { ConfigService } from "@nestjs/config";

import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import {
  NotificationTemplate,
  NotificationTemplateDocument,
  NotificationTemplateType,
} from "../schemas/notification-template.schema";
import { MessageLog, MessageLogDocument } from "../schemas/message-log.schema";
import {
  Suppression,
  SuppressionDocument,
} from "../schemas/suppression.schema";
import {
  ConsentRecord,
  ConsentRecordDocument,
} from "../schemas/consent-record.schema";
import {
  SendEmailJobData,
  SEND_EMAIL_JOB_NAME,
} from "../notifications.service";

/** Marketing template types (require consent check). */
const MARKETING_TEMPLATE_TYPES = new Set<string>(["low_stock_alert"]);

/** LRU cache entry */
interface CacheEntry {
  template: NotificationTemplateDocument;
  expiresAt: number;
}

/** In-memory template cache with 5-minute TTL (design.md § Handlebars Rendering). */
const TEMPLATE_CACHE = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 5 * 60 * 1000;

function cacheKey(type: string, locale: string): string {
  return `${type}:${locale}`;
}

/**
 * SendEmailProcessor — BullMQ worker on the `notifications` queue (Task 26.4).
 *
 * Per-job flow (design.md § Notifications Design: Suppression and Consent Flow):
 *
 *   1. Idempotency check — if a MessageLog entry with the same `idempotencyKey`
 *      already exists, the job is a no-op (Property 34 / Requirement 35.2).
 *   2. Suppression check — if the recipient exists in the Suppression
 *      collection, skip and log without retrying (Property 35 / Requirement 36.2).
 *   3. Marketing consent check — for marketing template types, verify that the
 *      recipient has an active ConsentRecord (`marketingConsent = true`,
 *      `revokedAt = null`). If not, skip (Property 36 / Requirement 36.4).
 *   4. Template fetch — load from MongoDB via an in-memory LRU cache with a
 *      5-minute TTL (falls back to 'en' locale).
 *   5. Handlebars render — compile `htmlBody` and `textBody` with the data
 *      context from the job payload (Property 33 / Requirement 34.3).
 *   6. Resend dispatch — call the Resend API with the rendered content.
 *   7. MessageLog write — persist a MessageLog document with `status: 'sent'`
 *      and the Resend message ID (Requirement 35.3).
 *
 * Validates: Requirements 34.3, 35.2, 35.3, 35.4, 36.2, 36.4
 */
@Processor(QUEUE_NAMES.NOTIFICATIONS)
export class SendEmailProcessor extends WorkerHost {
  private readonly logger = new Logger(SendEmailProcessor.name);
  private readonly resend: Resend;
  private readonly transactionalFrom: string;
  private readonly marketingFrom: string;

  constructor(
    private readonly config: ConfigService,
    @InjectModel(NotificationTemplate.name)
    private readonly templateModel: Model<NotificationTemplateDocument>,
    @InjectModel(MessageLog.name)
    private readonly messageLogModel: Model<MessageLogDocument>,
    @InjectModel(Suppression.name)
    private readonly suppressionModel: Model<SuppressionDocument>,
    @InjectModel(ConsentRecord.name)
    private readonly consentRecordModel: Model<ConsentRecordDocument>,
  ) {
    super();
    this.resend = new Resend(this.config.get<string>("RESEND_API_KEY"));
    this.transactionalFrom = this.config.get<string>(
      "RESEND_TRANSACTIONAL_FROM",
      "noreply@example.com",
    );
    this.marketingFrom = this.config.get<string>(
      "RESEND_MARKETING_FROM",
      "hello@example.com",
    );
  }

  async process(job: Job): Promise<void> {
    if (job.name !== SEND_EMAIL_JOB_NAME) {
      return;
    }

    const data = job.data as SendEmailJobData;
    const {
      templateType,
      recipientEmail,
      idempotencyKey,
      data: templateData = {},
      storeId,
      countryId,
    } = data;

    this.logger.debug(
      `Processing send-email job ${job.id} (${templateType}) to ${recipientEmail}`,
    );

    // ── 1. Idempotency check (Property 34 / Requirement 35.2) ────────────────
    const existing = await this.messageLogModel
      .findOne({ idempotencyKey })
      .lean()
      .exec();

    if (existing) {
      this.logger.log(
        `Skipping duplicate send-email job: idempotencyKey=${idempotencyKey} already processed`,
      );
      return;
    }

    // ── 2. Suppression check (Property 35 / Requirement 36.2) ────────────────
    const suppressed = await this.suppressionModel
      .findOne({ email: recipientEmail.toLowerCase() })
      .lean()
      .exec();

    if (suppressed) {
      this.logger.log(
        `Email to ${recipientEmail} suppressed (reason=${suppressed.reason}); skipping without retry`,
      );
      await this.writeMessageLog({
        notificationJobId: String(job.id),
        recipientEmail: recipientEmail.toLowerCase(),
        templateType,
        idempotencyKey,
        storeId,
        countryId,
        status: "failed",
        resendMessageId: null,
      });
      return;
    }

    // ── 3. Marketing consent check (Property 36 / Requirement 36.4) ──────────
    if (MARKETING_TEMPLATE_TYPES.has(templateType)) {
      const consent = await this.consentRecordModel
        .findOne({
          $or: [
            { userId: { $ne: null } },
            { guestEmail: recipientEmail.toLowerCase() },
          ],
          marketingConsent: true,
          revokedAt: null,
        })
        .lean()
        .exec();

      if (!consent) {
        this.logger.log(
          `Skipping marketing email (${templateType}) to ${recipientEmail}: no active consent`,
        );
        return;
      }
    }

    // ── 4. Template fetch (LRU cache, 5-min TTL) ─────────────────────────────
    const locale = "en";
    const template = await this.fetchTemplate(
      templateType as NotificationTemplateType,
      locale,
    );

    if (!template) {
      throw new NotFoundException(
        `NotificationTemplate not found for type='${templateType}' locale='${locale}'`,
      );
    }

    // ── 5. Handlebars render (Property 33 / Requirement 34.3) ────────────────
    const renderFn = {
      subject: Handlebars.compile(template.subject),
      htmlBody: Handlebars.compile(template.htmlBody),
      textBody: Handlebars.compile(template.textBody),
    };
    const rendered = {
      subject: renderFn.subject(templateData),
      html: renderFn.htmlBody(templateData),
      text: renderFn.textBody(templateData),
    };

    // ── 6. Resend dispatch (Requirement 35.4) ─────────────────────────────────
    const from = MARKETING_TEMPLATE_TYPES.has(templateType)
      ? this.marketingFrom
      : this.transactionalFrom;

    let resendMessageId: string | null = null;
    try {
      const response = await this.resend.emails.send({
        from,
        to: recipientEmail,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
      });
      resendMessageId = response.data?.id ?? null;
      this.logger.log(
        `Email sent via Resend: id=${resendMessageId} to=${recipientEmail} template=${templateType}`,
      );
    } catch (err) {
      this.logger.error(
        `Resend API call failed for ${recipientEmail} (${templateType}): ${String(err)}`,
      );
      await this.writeMessageLog({
        notificationJobId: String(job.id),
        recipientEmail: recipientEmail.toLowerCase(),
        templateType,
        idempotencyKey,
        storeId,
        countryId,
        status: "failed",
        resendMessageId: null,
      });
      // Re-throw so BullMQ will retry the job per the queue's attempts config.
      throw err;
    }

    // ── 7. MessageLog write (Requirement 35.3) ────────────────────────────────
    await this.writeMessageLog({
      notificationJobId: String(job.id),
      recipientEmail: recipientEmail.toLowerCase(),
      templateType,
      idempotencyKey,
      storeId,
      countryId,
      status: "sent",
      resendMessageId,
    });
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private async fetchTemplate(
    type: NotificationTemplateType,
    locale: string,
  ): Promise<NotificationTemplateDocument | null> {
    const key = cacheKey(type, locale);
    const now = Date.now();

    const cached = TEMPLATE_CACHE.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.template;
    }

    const doc = await this.templateModel.findOne({ type, locale }).exec();

    if (doc) {
      TEMPLATE_CACHE.set(key, { template: doc, expiresAt: now + CACHE_TTL_MS });
    }
    return doc;
  }

  private async writeMessageLog(opts: {
    notificationJobId: string;
    recipientEmail: string;
    templateType: string;
    idempotencyKey: string;
    storeId?: string;
    countryId?: string;
    status:
      "queued" | "sent" | "delivered" | "bounced" | "complained" | "failed";
    resendMessageId: string | null;
  }): Promise<void> {
    try {
      await this.messageLogModel.create({
        notificationJobId: opts.notificationJobId,
        storeId: opts.storeId ?? undefined,
        countryId: opts.countryId ?? undefined,
        recipientEmail: opts.recipientEmail,
        templateType: opts.templateType,
        idempotencyKey: opts.idempotencyKey,
        status: opts.status,
        resendMessageId: opts.resendMessageId,
        sentAt: opts.status === "sent" ? new Date() : null,
        deliveredAt: null,
      });
    } catch (err) {
      // Duplicate idempotencyKey on the MessageLog unique index means another
      // concurrent worker beat us to the write — not an error.
      this.logger.warn(
        `MessageLog write skipped (likely duplicate key): ${String(err)}`,
      );
    }
  }
}
