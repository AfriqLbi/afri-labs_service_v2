import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Job } from "bullmq";
import { Model } from "mongoose";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import { GroupOrder, GroupOrderDocument } from "../schemas/group-order.schema";
import { CLOSE_GROUP_ORDER_JOB } from "../group-orders.service";

/**
 * Requirements: 8.4
 * Fires at the group order deadline. If submitted count >= minQty → confirmed; else → cancelled.
 */
@Processor(QUEUE_NAMES.INVENTORY)
export class CloseGroupOrderProcessor extends WorkerHost {
  private readonly logger = new Logger(CloseGroupOrderProcessor.name);

  constructor(
    @InjectModel(GroupOrder.name)
    private readonly groupOrderModel: Model<GroupOrderDocument>,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name !== CLOSE_GROUP_ORDER_JOB) return;

    const { groupOrderId } = job.data as { groupOrderId: string };
    const doc = await this.groupOrderModel.findById(groupOrderId).exec();

    if (!doc || doc.status !== "open") return;

    const submittedCount = doc.members.filter((m) => m.status === "submitted").length;
    const newStatus = submittedCount >= doc.minQty ? "confirmed" : "cancelled";

    await this.groupOrderModel
      .findByIdAndUpdate(groupOrderId, { $set: { status: newStatus } })
      .exec();

    this.logger.log(`GroupOrder ${groupOrderId} → ${newStatus} (${submittedCount}/${doc.minQty} submitted)`);
  }
}
