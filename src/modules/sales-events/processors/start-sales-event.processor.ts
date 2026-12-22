import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Job } from "bullmq";
import { Model } from "mongoose";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import { SalesEvent, SalesEventDocument } from "../schemas/sales-event.schema";

export const START_SALES_EVENT_JOB = "start_event";

/** Requirements: 5.2, 5.3 */
@Processor(QUEUE_NAMES.SALES_EVENTS)
export class StartSalesEventProcessor extends WorkerHost {
  private readonly logger = new Logger(StartSalesEventProcessor.name);

  constructor(
    @InjectModel(SalesEvent.name)
    private readonly salesEventModel: Model<SalesEventDocument>,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name !== START_SALES_EVENT_JOB) return;

    const { eventId } = job.data as { eventId: string };
    const result = await this.salesEventModel
      .findOneAndUpdate(
        { _id: eventId, status: "scheduled" },
        { $set: { status: "live" } },
      )
      .exec();

    if (result) {
      this.logger.log(`SalesEvent ${eventId} transitioned to live`);
    } else {
      this.logger.warn(`SalesEvent ${eventId} not found or not in scheduled status`);
    }
  }
}
