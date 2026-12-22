import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Req,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectModel } from "@nestjs/mongoose";
import { Request } from "express";
import { Model } from "mongoose";
import * as crypto from "crypto";

import { Public } from "../../shared/decorators/public.decorator";
import { AppConfig } from "../../core/config/configuration";
import {
  MessageLog,
  MessageLogDocument,
} from "./schemas/message-log.schema";
import {
  Suppression,
  SuppressionDocument,
} from "./schemas/suppression.schema";

/** Express request that may carry the raw body Buffer (when NestJS rawBody capture is on). */
type RawBodyRequest = Request & { rawBody?: Buffer };

/**
 * Svix webhook signature verification using HMAC-SHA256.
 *
 * Resend uses the Svix webhook library under the hood. The signed content is:
 *   `{svix-id}.{svix-timestamp}.{raw-body}`
 *
 * The secret is base64-encoded after stripping the `whsec_` prefix.
 * The expected signature is HMAC-SHA256 over that content, then base64-encoded.
 * Resend may send multiple comma-separated signatures in `svix-signature`
 * (key rotation); a request is valid if any one signature matches.
 *
 * Reference: https://docs.svix.com/receiving/verifying-payloads/how-manual
 */
function verifySvixSignature(
  svixId: string,
  svixTimestamp: string,
  svixSignature: string,
  rawBody: Buffer,
  secret: string,
): boolean {
  try {
    // The secret may be prefixed with "whsec_"; strip it before base64 decode.
    const secretBytes = Buffer.from(
      secret.startsWith("whsec_") ? secret.slice(6) : secret,
      "base64",
    );

    const toSign = `${svixId}.${svixTimestamp}.${rawBody.toString("utf8")}`;
    const expected = crypto
      .createHmac("sha256", secretBytes)
      .update(toSign)
      .digest("base64");

    // svix-signature may contain multiple "v1,<sig>" entries separated by spaces.
    const candidateSignatures = svixSignature
      .split(" ")
      .filter(Boolean)
      .map((entry) => {
        const [, sig] = entry.split(",");
        return sig ?? "";
      })
      .filter(Boolean);

    return candidateSignatures.some((candidate) =>
      crypto.timingSafeEqual(Buffer.from(candidate, "base64"), Buffer.from(expected, "base64")),
    );
  } catch {
    return false;
  }
}

/**
 * ResendWebhookController — inbound webhook handler for Resend delivery events (Task 27.1).
 *
 * Route: `POST /notifications/webhooks/resend` (global prefix adds `/api/v1`).
 * The endpoint is @Public so no JWT is required — Resend calls it without a user token.
 *
 * Security: every request is verified against `RESEND_WEBHOOK_SECRET` using the
 * Svix HMAC-SHA256 scheme via the `svix-id`, `svix-timestamp`, and `svix-signature`
 * headers. Requests that fail verification are rejected with HTTP 400 and no DB
 * writes are made (Requirement 36.3).
 *
 * Event handling (Requirements 36.1, 36.5, 36.6, 36.7):
 *   - `email.delivered`  → update MessageLog status = 'delivered', set deliveredAt = now
 *   - `email.bounced`    → update MessageLog status = 'bounced'; upsert Suppression(reason='bounce')
 *   - `email.complained` → update MessageLog status = 'complained'; upsert Suppression(reason='complaint')
 *
 * MessageLog is looked up by `resendMessageId` (from payload `data.email_id`).
 * Updates use `$set` so other fields are never clobbered.
 *
 * Validates: Requirements 36.3, 36.5, 36.6, 36.7
 */
@Public()
@Controller("notifications/webhooks")
export class ResendWebhookController {
  private readonly logger = new Logger(ResendWebhookController.name);

  constructor(
    private readonly configService: ConfigService<AppConfig, true>,
    @InjectModel(MessageLog.name)
    private readonly messageLogModel: Model<MessageLogDocument>,
    @InjectModel(Suppression.name)
    private readonly suppressionModel: Model<SuppressionDocument>,
  ) {}

  @Post("resend")
  @HttpCode(HttpStatus.OK)
  async handleResendWebhook(
    @Req() req: RawBodyRequest,
    @Headers("svix-id") svixId: string,
    @Headers("svix-timestamp") svixTimestamp: string,
    @Headers("svix-signature") svixSignature: string,
  ): Promise<{ received: boolean }> {
    const webhookSecret = this.configService.get<AppConfig["resend"]>("resend").webhookSecret;

    // ── 1. Verify signature ────────────────────────────────────────────────
    if (!svixId || !svixTimestamp || !svixSignature) {
      throw new BadRequestException("Missing Svix signature headers");
    }

    const rawBody = this.readRawBody(req);

    const isValid = verifySvixSignature(
      svixId,
      svixTimestamp,
      svixSignature,
      rawBody,
      webhookSecret,
    );

    if (!isValid) {
      this.logger.warn("Resend webhook signature verification failed");
      throw new BadRequestException("Resend webhook signature verification failed");
    }

    // ── 2. Parse payload ───────────────────────────────────────────────────
    let payload: ResendWebhookPayload;
    try {
      payload = JSON.parse(rawBody.toString("utf8")) as ResendWebhookPayload;
    } catch {
      throw new BadRequestException("Invalid webhook payload JSON");
    }

    const { type, data } = payload;
    const emailId = data?.email_id;
    const recipientEmail = (data?.to?.[0] ?? "").toLowerCase();

    this.logger.log(`Resend webhook received: type=${type} email_id=${emailId}`);

    // ── 3. Handle event types ──────────────────────────────────────────────
    switch (type) {
      case "email.delivered":
        await this.handleDelivered(emailId);
        break;

      case "email.bounced":
        await this.handleBounced(emailId, recipientEmail);
        break;

      case "email.complained":
        await this.handleComplained(emailId, recipientEmail);
        break;

      default:
        // Unknown event types are silently ignored — Resend may add new types.
        this.logger.debug(`Ignoring unhandled Resend event type: ${type}`);
    }

    return { received: true };
  }

  // ── Private handlers ───────────────────────────────────────────────────────

  private async handleDelivered(emailId: string | undefined): Promise<void> {
    if (!emailId) return;
    await this.messageLogModel
      .findOneAndUpdate(
        { resendMessageId: emailId },
        { $set: { status: "delivered", deliveredAt: new Date() } },
      )
      .exec();
  }

  private async handleBounced(
    emailId: string | undefined,
    recipientEmail: string,
  ): Promise<void> {
    if (emailId) {
      await this.messageLogModel
        .findOneAndUpdate(
          { resendMessageId: emailId },
          { $set: { status: "bounced" } },
        )
        .exec();
    }

    if (recipientEmail) {
      await this.upsertSuppression(recipientEmail, "bounce");
    }
  }

  private async handleComplained(
    emailId: string | undefined,
    recipientEmail: string,
  ): Promise<void> {
    if (emailId) {
      await this.messageLogModel
        .findOneAndUpdate(
          { resendMessageId: emailId },
          { $set: { status: "complained" } },
        )
        .exec();
    }

    if (recipientEmail) {
      await this.upsertSuppression(recipientEmail, "complaint");
    }
  }

  /**
   * Upsert a Suppression document for the given email address.
   * Uses `updateOne` with `upsert: true` so a duplicate address (unique index)
   * simply refreshes the suppressedAt timestamp rather than throwing.
   */
  private async upsertSuppression(
    email: string,
    reason: "bounce" | "complaint",
  ): Promise<void> {
    await this.suppressionModel
      .updateOne(
        { email },
        { $set: { reason, suppressedAt: new Date() } },
        { upsert: true },
      )
      .exec();
  }

  /** Raw body when captured; otherwise re-serialise the parsed body. */
  private readRawBody(req: RawBodyRequest): Buffer {
    if (req.rawBody) return req.rawBody;
    return Buffer.from(JSON.stringify(req.body ?? {}));
  }
}

// ── Payload type ────────────────────────────────────────────────────────────

interface ResendWebhookPayload {
  type: string;
  data: {
    email_id?: string;
    to?: string[];
    [key: string]: unknown;
  };
}
