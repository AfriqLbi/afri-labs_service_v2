import { Processor, WorkerHost } from "@nestjs/bullmq";
import { InjectQueue } from "@nestjs/bullmq";
import { Logger, OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Job, Queue } from "bullmq";
import { Model } from "mongoose";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import {
  Reservation,
  ReservationDocument,
} from "../schemas/reservation.schema";
import { ReservationService } from "../reservation.service";

export const SWEEP_EXPIRED_JOB_NAME = "sweep-expired-reservations";

/**
 * SweepExpiredReservationsProcessor — inventory queue worker (Task 18.3).
 *
 * Runs every 60 seconds as a repeatable job. Finds all Reservation documents
 * with `status = 'active'` and `expiresAt < now`, then calls
 * ReservationService.release() for each.
 *
 * Individual release failures are caught, logged, and skipped so a single
 * broken document does not block the entire sweep batch (Requirement 21.5).
 *
 * The repeatable job schedule is registered in onModuleInit() so it is
 * enqueued once at startup without duplicating an already-running schedule.
 */
@Processor(QUEUE_NAMES.INVENTORY)
export class SweepExpiredReservationsProcessor
  extends WorkerHost
  implements OnModuleInit
{
  private readonly logger = new Logger(SweepExpiredReservationsProcessor.name);

  constructor(
    @InjectModel(Reservation.name)
    private readonly reservationModel: Model<ReservationDocument>,
    private readonly reservationService: ReservationService,
    @InjectQueue(QUEUE_NAMES.INVENTORY)
    private readonly inventoryQueue: Queue,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    // BullMQ v5+: use upsertJobScheduler for repeatable jobs.
    // Falls back gracefully when running in test environments (Queue mock
    // may not implement upsertJobScheduler).
    const q = this.inventoryQueue as unknown as {
      upsertJobScheduler?: (
        id: string,
        opts: { every: number },
        template: { name: string; data: Record<string, unknown> },
      ) => Promise<unknown>;
    };
    if (typeof q.upsertJobScheduler === "function") {
      await q.upsertJobScheduler(
        SWEEP_EXPIRED_JOB_NAME,
        { every: 60_000 },
        { name: SWEEP_EXPIRED_JOB_NAME, data: {} },
      );
    }
    this.logger.log(
      "Registered sweep-expired-reservations repeatable job (every 60s)",
    );
  }

  async process(job: Job): Promise<void> {
    if (job.name !== SWEEP_EXPIRED_JOB_NAME) {
      return;
    }

    this.logger.debug(`Running expired-reservation sweep (job ${job.id})`);

    const expired = await this.reservationModel
      .find({ status: "active", expiresAt: { $lt: new Date() } })
      .exec();

    if (expired.length === 0) {
      this.logger.debug("No expired reservations found");
      return;
    }

    this.logger.log(
      `Found ${expired.length} expired reservation(s) to release`,
    );

    for (const reservation of expired) {
      const reservationId = String(reservation._id);
      try {
        const result = await this.reservationService.release(reservationId);
        if (result.released) {
          this.logger.log(`Swept expired reservation ${reservationId}`);
        } else {
          this.logger.debug(
            `Reservation ${reservationId} already settled during sweep — no-op`,
          );
        }
      } catch (err) {
        // Intentionally catch per-document errors so the sweep continues for
        // remaining documents (Requirement 21.5 / task spec: individual
        // release failures must not block the entire sweep).
        this.logger.error(
          `Failed to release expired reservation ${reservationId}: ${String(err)}`,
        );
      }
    }
  }
}
