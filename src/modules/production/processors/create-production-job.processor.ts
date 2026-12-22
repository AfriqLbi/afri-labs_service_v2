import { Logger } from "@nestjs/common";
import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Job } from "bullmq";

import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import {
  CREATE_PRODUCTION_JOB_JOB_NAME,
  ProductionService,
} from "../production.service";

/** Job data shape produced by ProcessWebhookProcessor (Requirement 5.2). */
export interface CreateProductionJobJobData {
  orderId: string;
  customRequestId: string | null;
  storeId: string;
  countryId: string;
}

/**
 * CreateProductionJobProcessor — `production` queue worker (Task 8.3).
 *
 * Handles `create_production_job` jobs enqueued by the payments webhook
 * processor after payment confirmation for an Order whose
 * `channel = 'custom_request'` (Requirements 5.2, 5.3).
 *
 * Per delivery:
 *   1. Delegate to ProductionService.createFromOrder(orderId, customRequestId),
 *      which creates the ProductionJob, transitions the Order
 *      confirmed → in_production, transitions the CustomRequest
 *      quote_accepted → in_production, enqueues the `production_started`
 *      notification and the `production_job_created` audit job.
 *
 * Errors are NOT swallowed: a failed job stays visible in the BullMQ
 * failed set (removeOnFail: false on the production queue).
 */
@Processor(QUEUE_NAMES.PRODUCTION)
export class CreateProductionJobProcessor extends WorkerHost {
  private readonly logger = new Logger(CreateProductionJobProcessor.name);

  constructor(private readonly productionService: ProductionService) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name !== CREATE_PRODUCTION_JOB_JOB_NAME) {
      // Job routed to this worker but not ours — other processors on the
      // `production` queue handle their own job names.
      return;
    }

    const data = job.data as CreateProductionJobJobData;

    this.logger.debug(
      `Processing create_production_job job ${job.id}: orderId=${data.orderId}`,
    );

    const created = await this.productionService.createFromOrder(
      data.orderId,
      data.customRequestId ?? null,
    );

    this.logger.log(
      `ProductionJob ${String(created._id)} created for order ${data.orderId}`,
    );
  }
}
