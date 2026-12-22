import {
  BadRequestException,
  ConflictException,
  Inject,
  Logger,
  NotFoundException,
  forwardRef,
} from "@nestjs/common";
import { InjectQueue, Processor, WorkerHost } from "@nestjs/bullmq";
import { InjectModel } from "@nestjs/mongoose";
import { Job, Queue } from "bullmq";
import { Model, Types } from "mongoose";

import { PROCESS_WEBHOOK_JOB_NAME } from "../payments-webhook.controller";
import {
  PAYMENT_STATUS_VALUES,
  Payment,
  PaymentDocument,
  PaymentStatus,
} from "../schemas/payment.schema";

const TERMINAL_EVENT_STATUSES = new Set<string>(
  PAYMENT_STATUS_VALUES.filter((value) =>
    ["succeeded", "failed", "disputed"].includes(value),
  ),
);
import { Order, OrderDocument } from "../../orders/schemas/order.schema";
import { User, UserDocument } from "../../auth/schemas/user.schema";
import { ReservationService } from "../../inventory/reservation.service";
import { AuditService } from "../../../core/audit/audit.service";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import { ErrorCode } from "../../../shared/types/error-codes";
import { CustomRequestsService } from "../../custom-requests/custom-requests.service";
import { EventEmitter2 } from "@nestjs/event-emitter";

/** BullMQ job name enqueued onto the `production` queue (Task 8.3 / Req 5.2). */
export const CREATE_PRODUCTION_JOB_JOB_NAME = "create_production_job";

/**
 * Payload shape produced by PaymentsWebhookController.ingest() (Task 23.3)
 * for every `process-webhook` job on the `payments` queue.
 */
export interface ProcessWebhookJobData {
  provider: string;
  eventType: string;
  reference: string;
  status: string;
  amountMinorUnits: number;
  currency: string;
  /** Full normalised WebhookEvent emitted by the provider adapter. */
  event?: {
    event: string;
    reference: string;
    status: string;
    amountMinorUnits: number;
    currency: string;
    metadata: Record<string, unknown>;
  };
}

/** Notification template / job names enqueued on the notifications queue. */
export const ORDER_PAID_JOB_NAME = "order_paid";
export const PAYMENT_FAILED_JOB_NAME = "payment_failed";

/** Raw event persisted into Payment.webhookEvents when no event object rides along. */
function buildRawEvent(data: ProcessWebhookJobData): Record<string, unknown> {
  if (data.event) return { ...data.event } as Record<string, unknown>;
  return {
    event: data.eventType,
    reference: data.reference,
    status: data.status,
    amountMinorUnits: data.amountMinorUnits,
    currency: data.currency,
    metadata: {},
  };
}

/**
 * ProcessWebhookProcessor — payments queue worker (Task 23.4).
 *
 * Handles `process-webhook` jobs enqueued by the raw-body webhook ingestion
 * controller after a gateway signature verified successfully (Property 31
 * gatekeeping already happened at ingestion).
 *
 * Per delivery:
 *   1. Load the Payment by gateway reference (falls back to idempotencyKey).
 *      A missing Payment throws so the failed job stays visible for
 *      reconcile / seed backfill (removeOnFail: false, Requirement 40.4).
 *   2. Enqueue the append-only audit job `payment_webhook_received`
 *      (Requirement 5.5).
 *   3. Idempotency: when the Payment already carries a webhookEvents entry
 *      for this (eventType, reference) delivery, complete without any
 *      further state change — BullMQ additionally deduplicates deliveries
 *      by jobId `{reference}:{eventType}` at the queue layer.
 *   4. Append the raw event via `$push` (never `$pull`) and $set the mapped
 *      status in one atomic update (Requirements 29.3, 30.4).
 *   5. On `succeeded`: run ReservationService.commit(orderId) — the
 *      five-step paid → confirmed stock-commit transaction (Requirements
 *      22.1–22.3) — then fire-and-forget enqueue the `order_paid`
 *      notification. A ConflictException from a concurrently applied commit
 *      is swallowed only when the Order is observably already `confirmed`;
 *      anything else rethrows so the job retries with the queue's
 *      3-attempt exponential backoff and remains visible on final failure.
 *   6. On `failed`: fire-and-forget enqueue the `payment_failed`
 *      notification (no stock commit runs).
 *
 * Errors are never swallowed wholesale — failed jobs must surface in the
 * BullMQ failed set (Requirement 40.4).
 */
@Processor(QUEUE_NAMES.PAYMENTS)
export class ProcessWebhookProcessor extends WorkerHost {
  private readonly logger = new Logger(ProcessWebhookProcessor.name);

  constructor(
    @InjectModel(Payment.name)
    private readonly paymentModel: Model<PaymentDocument>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly reservationService: ReservationService,
    private readonly auditService: AuditService,
    @InjectQueue(QUEUE_NAMES.NOTIFICATIONS)
    private readonly notificationsQueue: Queue,
    @InjectQueue(QUEUE_NAMES.PRODUCTION)
    private readonly productionQueue: Queue,
    @Inject(forwardRef(() => CustomRequestsService))
    private readonly customRequestsService: CustomRequestsService,
    private readonly eventEmitter: EventEmitter2,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name !== PROCESS_WEBHOOK_JOB_NAME) {
      // Job routed to this worker but not ours — other processors on the
      // payments queue handle their own job names.
      return;
    }

    const data = job.data as ProcessWebhookJobData;
    if (!data || typeof data.reference !== "string" || data.reference === "") {
      throw new BadRequestException({
        code: ErrorCode.VALIDATION_ERROR,
        message: "process-webhook job data is missing a gateway reference",
        details: [
          { field: "reference", message: "must be a non-empty string" },
        ],
      });
    }

    const payment = await this.loadPayment(data.reference);
    const orderId = String(payment.orderId);
    const mappedStatus = this.mapStatus(data.status);

    // Requirement 5.5 — append-only audit trail for every verified webhook.
    this.auditService.enqueue({
      entity: "Payment",
      entityId: String((payment as unknown as { _id: Types.ObjectId })._id),
      action: "payment_webhook_received",
      actorId: "system",
      storeId: String(payment.storeId),
      countryId: String(payment.countryId),
      after: {
        status: mappedStatus,
        reference: data.reference,
      },
    });

    // Idempotent replay: the event is already recorded on the Payment, so
    // no status write, stock commit, or notification enqueue repeats.
    if (this.hasRecordedEvent(payment, data)) {
      this.logger.debug(
        `Webhook ${data.eventType} for reference ${data.reference} already recorded — idempotent no-op`,
      );
      return;
    }

    // Requirements 29.3 / 30.4 — append-only $push plus status $set in ONE
    // atomic update; webhookEvents is never pulled or replaced.
    await this.paymentModel
      .findOneAndUpdate(
        { _id: (payment as unknown as { _id: Types.ObjectId })._id },
        {
          $push: { webhookEvents: buildRawEvent(data) },
          $set: { status: mappedStatus },
        },
        { new: true },
      )
      .exec();

    // The Order is needed for the notification recipient and for the
    // benign-conflict classification below; commit() itself re-reads it.
    const order = await this.orderModel.findById(payment.orderId).exec();

    if (mappedStatus === "succeeded") {
      try {
        await this.reservationService.commit(orderId);
      } catch (err) {
        if (!this.isBenignCommitConflict(err, order)) throw err;
        this.logger.warn(
          `Reservation commit for order ${orderId} raced with a concurrent webhook/reconcile run; ` +
            "the order is already confirmed — treating as idempotent success",
        );
      }

      // Requirement 4.6 — after payment confirmation for a custom-request
      // order, lock price and measurements on the linked CustomRequest so
      // that no further mutation of quote lines or measurements is allowed.
      if (order?.channel === "custom_request" && order?.customRequestId) {
        const customRequestId = String(order.customRequestId);
        await this.customRequestsService.lock(customRequestId).catch((err) => {
          // Log but do not fail the job — the payment has succeeded and stock
          // has been committed; a lock failure is non-fatal and can be
          // resolved manually or by a reconcile sweep.
          this.logger.error(
            `Failed to lock CustomRequest ${customRequestId} after payment confirmation for order ${orderId}: ${String(err)}`,
          );
        });

        // Requirements 5.2, 5.3 — enqueue the `create_production_job` job on
        // the `production` queue so a ProductionJob is created automatically
        // for the confirmed custom-request order. Transport failures are
        // logged but never fail the payment webhook processing; the reconcile
        // sweep can backfill a missed job.
        await this.productionQueue
          .add(
            CREATE_PRODUCTION_JOB_JOB_NAME,
            {
              orderId,
              customRequestId,
              storeId: String(order.storeId),
              countryId: String(order.countryId),
            },
            {
              jobId: `${CREATE_PRODUCTION_JOB_JOB_NAME}:${orderId}`,
              removeOnComplete: true,
            },
          )
          .catch((err) => {
            this.logger.error(
              `Failed to enqueue create_production_job for order ${orderId}: ${String(err)}`,
            );
          });
      }

      // Phase 4 (Task 8.5): emit the `order_paid` domain event so
      // LoyaltyService credits points from the resolved earn rule.
      if (order?.customerId) {
        this.eventEmitter.emit("order_paid", {
          orderId,
          storeId: order.storeId ? String(order.storeId) : null,
          countryId: order.countryId ? String(order.countryId) : null,
          customerId: String(order.customerId),
          total: order.total ?? 0,
        });
      }

      await this.enqueueOrderNotification(
        ORDER_PAID_JOB_NAME,
        payment,
        order,
        data,
      );
      return;
    }

    if (mappedStatus === "failed") {
      await this.enqueueOrderNotification(
        PAYMENT_FAILED_JOB_NAME,
        payment,
        order,
        data,
      );
    }

    // 'disputed' and any unmapped status persist above and stop here — no
    // stock commit and no customer notification fire for them in Phase 1.
  }

  /** Load a Payment by gateway reference, then by idempotencyKey. */
  private async loadPayment(reference: string): Promise<PaymentDocument> {
    const payment =
      (await this.paymentModel.findOne({ reference }).exec()) ??
      (await this.paymentModel.findOne({ idempotencyKey: reference }).exec());

    if (!payment) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `No Payment document found for webhook reference ${reference}`,
      });
    }
    return payment;
  }

  /** Map the event delivery status onto the Payment status enum. */
  private mapStatus(status: string | undefined): PaymentStatus {
    if (status && TERMINAL_EVENT_STATUSES.has(status)) {
      return status as PaymentStatus;
    }
    // Unmapped gateway statuses park the Payment as pending; the reconcile
    // processor (Task 23.6) re-verifies and resolves them later.
    return "pending";
  }

  /** True when the Payment already carries this exact delivery's event. */
  private hasRecordedEvent(
    payment: PaymentDocument,
    data: ProcessWebhookJobData,
  ): boolean {
    const events = Array.isArray(payment.webhookEvents)
      ? payment.webhookEvents
      : [];
    const eventType = data.event?.event ?? data.eventType;

    return events.some((entry) => {
      if (entry === null || typeof entry !== "object") return false;
      const candidate = entry as { event?: unknown; reference?: unknown };
      return (
        candidate.event === eventType &&
        String(candidate.reference) === String(data.reference)
      );
    });
  }

  /**
   * A swallowed ConflictException is only benign when the order is
   * observably already confirmed (a concurrent webhook / reconcile run
   * applied the paid → confirmed commit first). Anything else — including
   * an unreadable order — rethrows so the job stays visible.
   */
  private isBenignCommitConflict(
    err: unknown,
    order: OrderDocument | null,
  ): boolean {
    return (
      err instanceof ConflictException &&
      (order?.status as string | undefined) === "confirmed"
    );
  }

  /** Resolve the order's contact email — guestEmail, else the User email. */
  private async resolveRecipientEmail(
    order: OrderDocument | null,
  ): Promise<string | null> {
    if (!order) return null;
    if (order.guestEmail) return order.guestEmail;

    const customerId = order.customerId;
    if (!customerId) return null;

    const user = await this.userModel.findById(customerId).exec();
    return user?.email ?? null;
  }

  /**
   * Fire-and-forget `order_paid` / `payment_failed` notification enqueue on
   * the notifications queue, keyed `${templateType}:${orderId}` — the same
   * convention OrdersService uses for `order_placed` (Task 21.5). A Redis
   * blip must never fail an otherwise-applied webhook (Requirement 35.1).
   */
  private async enqueueOrderNotification(
    templateType: string,
    payment: PaymentDocument,
    order: OrderDocument | null,
    data: ProcessWebhookJobData,
  ): Promise<void> {
    const orderId = String(payment.orderId);
    const recipientEmail = await this.resolveRecipientEmail(order);

    if (!recipientEmail) {
      this.logger.warn(
        `No recipient email resolved for ${templateType} notification for order ${orderId} — skipping enqueue`,
      );
      return;
    }

    await this.notificationsQueue
      .add(
        templateType,
        {
          templateType,
          recipientEmail,
          data: {
            orderId,
            orderNumber: order?.orderNumber ?? null,
            reference: data.reference,
            amountMinorUnits: data.amountMinorUnits,
            currency: data.currency,
          },
        },
        {
          jobId: `${templateType}:${orderId}`,
          removeOnComplete: true,
        },
      )
      .catch(() => {
        // Notification enqueue failures are intentionally swallowed.
      });
  }
}
