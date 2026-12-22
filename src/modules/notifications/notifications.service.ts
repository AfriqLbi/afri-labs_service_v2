import { BadRequestException, Injectable } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";

import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { ErrorCode } from "../../shared/types/error-codes";
import {
  NOTIFICATION_TEMPLATE_TYPE_VALUES,
  NotificationTemplateType,
} from "./schemas/notification-template.schema";

/** BullMQ job name for SendEmailJob deliveries on the notifications queue. */
export const SEND_EMAIL_JOB_NAME = "send-email";

/** SendEmailAttempts — per-job override of the queue-wide 3-attempt default. */
const SEND_EMAIL_ATTEMPTS = 5;

/** Contract carried by every SendEmailJob payload (design.md § notifications queue). */
export interface SendEmailJobData {
  templateType: string;
  recipientEmail: string;
  data: Record<string, unknown>;
  idempotencyKey: string;
  storeId?: string;
  countryId?: string;
}

/** Input accepted by NotificationsService.enqueueEmail(). */
export interface EnqueueEmailInput {
  templateType: string;
  recipientEmail: string;
  data: Record<string, unknown>;
  idempotencyKey: string;
  storeId?: string;
  countryId?: string;
}

export interface EnqueueEmailResult {
  queued: true;
  jobId: string;
}

const VALID_TEMPLATE_TYPES: ReadonlySet<string> = new Set<string>(
  NOTIFICATION_TEMPLATE_TYPE_VALUES,
);

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validationError(message: string): BadRequestException {
  return new BadRequestException({
    code: ErrorCode.VALIDATION_ERROR,
    message,
  });
}

/**
 * NotificationsService — canonical enqueue entry point for email dispatch
 * (Task 26.3 / Requirement 35.1).
 *
 * enqueueEmail() pushes a SendEmailJob onto the `notifications` BullMQ queue
 * with the payload contract `{ templateType, recipientEmail, data,
 * idempotencyKey }` (plus optional storeId / countryId scoping fields the
 * SendEmailProcessor persists onto MessageLog) and a 5-attempt retry budget,
 * overriding the queue-wide default of 3.
 *
 * The BullMQ `jobId` is set to the caller-provided idempotencyKey, so Redis
 * itself deduplicates duplicate dispatches of the same logical notification
 * before the processor's MessageLog.idempotencyKey unique index (Property 34)
 * ever needs to fire.
 *
 * Dispatch is fire-and-forget: a Redis blip must never fail an otherwise
 * completed caller operation (the same guard OrdersService and the payment
 * webhook processor apply to their notification enqueues).
 *
 * Phase 1 dispatch paths that pre-date this service — OrdersService's
 * `order_placed` add, the payment webhook processor's `order_paid` /
 * `payment_failed` adds, and LowStockCheckProcessor's `low_stock_alert` add —
 * remain in place unchanged; they enqueue payloads with the same
 * SendEmailJobData field shape under their own job names/jobIds, and the
 * SendEmailProcessor landing in task 26.4 normalises consumption of both
 * families. New call sites should use enqueueEmail() from here on.
 */
@Injectable()
export class NotificationsService {
  constructor(
    @InjectQueue(QUEUE_NAMES.NOTIFICATIONS)
    private readonly notificationsQueue: Queue,
  ) {}

  /**
   * Enqueue a SendEmailJob (Requirement 35.1).
   *
   * Validates the required string fields up front and rejects an unknown
   * templateType with HTTP 400 VALIDATION_ERROR — an invalid job must never
   * reach the queue. The queue add itself is guarded so enqueue transport
   * failures resolve rather than reject.
   */
  async enqueueEmail(
    input: EnqueueEmailInput,
  ): Promise<EnqueueEmailResult> {
    if (!isNonEmptyString(input?.templateType)) {
      throw validationError("templateType must be a non-empty string");
    }
    if (!VALID_TEMPLATE_TYPES.has(input.templateType)) {
      throw validationError(
        `templateType '${input.templateType}' is not a supported notification template type`,
      );
    }
    if (!isNonEmptyString(input?.recipientEmail)) {
      throw validationError("recipientEmail must be a non-empty string");
    }
    if (!isNonEmptyString(input?.idempotencyKey)) {
      throw validationError("idempotencyKey must be a non-empty string");
    }

    const payload: SendEmailJobData = {
      templateType: input.templateType as NotificationTemplateType,
      recipientEmail: input.recipientEmail,
      data: input.data ?? {},
      idempotencyKey: input.idempotencyKey,
    };
    if (input.storeId !== undefined) payload.storeId = input.storeId;
    if (input.countryId !== undefined) payload.countryId = input.countryId;

    await this.notificationsQueue
      .add(SEND_EMAIL_JOB_NAME, payload, {
        jobId: input.idempotencyKey,
        removeOnComplete: true,
        attempts: SEND_EMAIL_ATTEMPTS,
      })
      .catch(() => {
        // Notification enqueue transport failures are intentionally
        // swallowed — never fail the caller's completed operation.
      });

    return { queued: true, jobId: input.idempotencyKey };
  }
}
