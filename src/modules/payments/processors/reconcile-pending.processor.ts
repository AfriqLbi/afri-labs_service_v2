import {
  ConflictException,
  Inject,
  Logger,
  OnModuleInit,
} from "@nestjs/common";
import { InjectQueue, Processor, WorkerHost } from "@nestjs/bullmq";
import { InjectModel } from "@nestjs/mongoose";
import { Job, Queue } from "bullmq";
import { Model, Types } from "mongoose";

import {
  Payment,
  PaymentDocument,
  PaymentStatus,
} from "../schemas/payment.schema";
import {
  PAYMENT_PROVIDER_REGISTRY,
  PaymentProviderRegistry,
} from "../payment-provider.registry";
import { ReservationService } from "../../inventory/reservation.service";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import {
  ORDER_PAID_JOB_NAME,
  PAYMENT_FAILED_JOB_NAME,
} from "./process-webhook.processor";

/** Job name for the repeatable reconcile sweep. */
export const RECONCILE_PENDING_JOB_NAME = "reconcile-pending";

/** How often the repeatable job fires, in milliseconds (every 10 minutes). */
const RECONCILE_EVERY_MS = 600_000;

/** Payments older than this window are eligible for reconciliation. */
const STALE_THRESHOLD_MS = 10 * 60 * 1000;

/**
 * ReconcilePendingProcessor — repeatable payments queue worker (Task 23.6).
 *
 * Registers a BullMQ repeatable `reconcile-pending` job on `OnModuleInit`
 * that fires every 10 minutes. Each sweep:
 *
 *   1. Fetches all Payment documents with `status IN ['initiated', 'pending']`
 *      and `createdAt < now − 10 min` (stale payments that never got a webhook).
 *   2. For each payment, looks up the gateway provider by `payment.provider`
 *      and calls `provider.verify(reference)`.
 *   3. If the provider returns `'succeeded'` or `'failed'` (a resolved status):
 *      - Updates the Payment document via `$set { status }`.
 *      - On `'succeeded'`: calls `ReservationService.commit(orderId)`, swallowing
 *        a benign ConflictException when the order is already confirmed, then
 *        fire-and-forgets an `order_paid` job on the notifications queue.
 *      - On `'failed'`: fire-and-forgets a `payment_failed` job on the
 *        notifications queue.
 *   4. Per-payment errors are caught and logged; they never abort the sweep.
 *
 * Validates: Requirements 32.1, 32.2, 32.3
 */
@Processor(QUEUE_NAMES.PAYMENTS)
export class ReconcilePendingProcessor
  extends WorkerHost
  implements OnModuleInit
{
  private readonly logger = new Logger(ReconcilePendingProcessor.name);

  constructor(
    @InjectModel(Payment.name)
    private readonly paymentModel: Model<PaymentDocument>,
    @Inject(PAYMENT_PROVIDER_REGISTRY)
    private readonly registry: PaymentProviderRegistry,
    private readonly reservationService: ReservationService,
    @InjectQueue(QUEUE_NAMES.PAYMENTS)
    private readonly paymentsQueue: Queue,
    @InjectQueue(QUEUE_NAMES.NOTIFICATIONS)
    private readonly notificationsQueue: Queue,
  ) {
    super();
  }

  /**
   * Registers the repeatable job once the module is fully initialised.
   * BullMQ v5+ uses `upsertJobScheduler` for repeatable jobs; calling this
   * on every restart is safe (it upserts, not duplicates).
   *
   * Falls back gracefully when running in test environments where the Queue
   * mock may not implement `upsertJobScheduler`.
   *
   * Validates: Requirement 32.1
   */
  async onModuleInit(): Promise<void> {
    const q = this.paymentsQueue as unknown as {
      upsertJobScheduler?: (
        id: string,
        opts: { every: number },
        template: { name: string; data: Record<string, unknown> },
      ) => Promise<unknown>;
    };

    if (typeof q.upsertJobScheduler === "function") {
      await q.upsertJobScheduler(
        RECONCILE_PENDING_JOB_NAME,
        { every: RECONCILE_EVERY_MS },
        { name: RECONCILE_PENDING_JOB_NAME, data: {} },
      );
    }

    this.logger.log(
      `Repeatable "${RECONCILE_PENDING_JOB_NAME}" job registered — every ${RECONCILE_EVERY_MS / 1000}s`,
    );
  }

  /**
   * Entry point called by BullMQ for every job on the `payments` queue.
   * Silently ignores jobs with a name other than `reconcile-pending`.
   */
  async process(job: Job): Promise<void> {
    if (job.name !== RECONCILE_PENDING_JOB_NAME) {
      return;
    }

    this.logger.log("Starting reconcile-pending sweep");

    const staleThreshold = new Date(Date.now() - STALE_THRESHOLD_MS);

    // Requirement 32.2 — query stale initiated/pending payments.
    const payments = await this.paymentModel
      .find({
        status: { $in: ["initiated", "pending"] },
        createdAt: { $lt: staleThreshold },
      })
      .exec();

    this.logger.log(
      `Found ${payments.length} stale payment(s) to reconcile (older than ${staleThreshold.toISOString()})`,
    );

    let resolved = 0;
    let errors = 0;

    for (const payment of payments) {
      try {
        await this.reconcileOne(payment);
        resolved++;
      } catch (err) {
        errors++;
        this.logger.error(
          `Failed to reconcile payment ${payment.reference} (id: ${String((payment as unknown as { _id: Types.ObjectId })._id)}): ${String(err instanceof Error ? err.message : err)}`,
          err instanceof Error ? err.stack : undefined,
        );
      }
    }

    this.logger.log(
      `Reconcile sweep complete — ${resolved} resolved, ${errors} errors out of ${payments.length} total`,
    );
  }

  /**
   * Reconciles a single Payment document against its gateway provider.
   *
   * Requirement 32.3 — calls `provider.verify(reference)` and, when the
   * provider returns a resolved status, updates the Payment and runs
   * the same downstream logic as ProcessWebhookProcessor (commit + notify).
   */
  private async reconcileOne(payment: PaymentDocument): Promise<void> {
    const provider = this.registry.get(payment.provider);

    if (!provider) {
      this.logger.warn(
        `No provider registered for "${payment.provider}" on payment ${payment.reference} — skipping`,
      );
      return;
    }

    const result = await provider.verify(payment.reference);

    // 'pending' means the gateway has not yet settled — nothing to do.
    if (result.status === "pending") {
      return;
    }

    // The provider returned a resolved status ('succeeded' or 'failed').
    const newStatus = result.status as PaymentStatus;
    const paymentId = (payment as unknown as { _id: Types.ObjectId })._id;
    const orderId = String(payment.orderId);

    // Atomically update the Payment status.
    await this.paymentModel
      .findByIdAndUpdate(
        paymentId,
        { $set: { status: newStatus } },
        { new: true },
      )
      .exec();

    this.logger.log(
      `Payment ${payment.reference} reconciled: ${payment.status} → ${newStatus}`,
    );

    if (newStatus === "succeeded") {
      await this.handleSucceeded(payment, orderId);
    } else if (newStatus === "failed") {
      await this.handleFailed(payment);
    }
  }

  /**
   * Runs the same post-payment logic as ProcessWebhookProcessor for a
   * successfully verified payment: commit the reservation and notify.
   */
  private async handleSucceeded(
    payment: PaymentDocument,
    orderId: string,
  ): Promise<void> {
    try {
      await this.reservationService.commit(orderId);
    } catch (err) {
      if (err instanceof ConflictException) {
        this.logger.warn(
          `Reservation commit for order ${orderId} already applied — treating as idempotent success`,
        );
      } else {
        // Re-throw non-benign errors so they are caught by the per-payment
        // try/catch in process() and logged at the sweep level.
        throw err;
      }
    }

    await this.notificationsQueue
      .add(
        ORDER_PAID_JOB_NAME,
        {
          templateType: ORDER_PAID_JOB_NAME,
          data: {
            orderId,
            reference: payment.reference,
            amountMinorUnits: payment.amountMinorUnits,
            currency: payment.currency,
          },
        },
        {
          jobId: `${ORDER_PAID_JOB_NAME}:${orderId}`,
          removeOnComplete: true,
        },
      )
      .catch(() => {
        // Notification enqueue failures are intentionally swallowed so that
        // a Redis blip does not roll back an already-committed reservation.
      });
  }

  /**
   * Fires the `payment_failed` notification for a provider-confirmed failure.
   */
  private async handleFailed(payment: PaymentDocument): Promise<void> {
    const orderId = String(payment.orderId);

    await this.notificationsQueue
      .add(
        PAYMENT_FAILED_JOB_NAME,
        {
          templateType: PAYMENT_FAILED_JOB_NAME,
          data: {
            orderId,
            reference: payment.reference,
            amountMinorUnits: payment.amountMinorUnits,
            currency: payment.currency,
          },
        },
        {
          jobId: `${PAYMENT_FAILED_JOB_NAME}:${orderId}`,
          removeOnComplete: true,
        },
      )
      .catch(() => {
        // Notification enqueue failures are intentionally swallowed.
      });
  }
}
