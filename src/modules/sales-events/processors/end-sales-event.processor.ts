import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Job } from "bullmq";
import { Model } from "mongoose";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import { SalesEvent, SalesEventDocument } from "../schemas/sales-event.schema";

export const END_SALES_EVENT_JOB = "end_event";

/** Requirements: 5.2, 5.3 */
@Processor(QUEUE_NAMES.SALES_EVENTS)
export class EndSalesEventProcessor extends WorkerHost {
  private readonly logger = new Logger(EndSalesEventProcessor.name);

  constructor(
    @InjectModel(SalesEvent.name)
    private readonly salesEventModel: Model<SalesEventDocument>,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name !== END_SALES_EVENT_JOB) return;

    const { eventId } = job.data as { eventId: string };
    const result = await this.salesEventModel
      .findOneAndUpdate(
        { _id: eventId, status: "live" },
        { $set: { status: "ended" } },
      )
      .exec();

    if (result) {
      this.logger.log(`SalesEvent ${eventId} transitioned to ended`);
    } else {
      this.logger.warn(`SalesEvent ${eventId} not found or not in live status`);
    }
  }
}
