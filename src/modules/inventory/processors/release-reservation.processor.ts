import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import { Job } from "bullmq";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import { ReservationService, RELEASE_RESERVATION_JOB_NAME } from "../reservation.service";

export interface ReleaseReservationJobData {
  reservationId: string;
  orderId: string;
  expiresAt: string;
}

/**
 * ReleaseReservationProcessor — inventory queue worker (Task 18.3).
 *
 * Handles delayed `release-reservation` jobs enqueued by
 * ReservationService.reserve() after the hold window expires.
 *
 * release() is idempotent: a redelivered or concurrently processed job for
 * the same reservationId is a safe no-op (the hold is already settled).
 *
 * Errors are intentionally NOT swallowed so that failed jobs surface in the
 * dead-letter set (BullMQ removeOnFail: false, Requirement 40.4).
 */
@Processor(QUEUE_NAMES.INVENTORY)
export class ReleaseReservationProcessor extends WorkerHost {
  private readonly logger = new Logger(ReleaseReservationProcessor.name);

  constructor(private readonly reservationService: ReservationService) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name !== RELEASE_RESERVATION_JOB_NAME) {
      // Job routed to this processor but not ours — no-op; other processors
      // in the same queue handle their own job names.
      return;
    }

    const data = job.data as ReleaseReservationJobData;
    const { reservationId, orderId } = data;

    this.logger.debug(
      `Processing release-reservation job ${job.id}: reservationId=${reservationId} orderId=${orderId}`,
    );

    const result = await this.reservationService.release(reservationId);

    if (result.released) {
      this.logger.log(
        `Released reservation ${reservationId} for order ${orderId}`,
      );
    } else {
      this.logger.debug(
        `Reservation ${reservationId} already settled — no-op (idempotent release)`,
      );
    }
  }
}
