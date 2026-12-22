import { Processor, WorkerHost } from "@nestjs/bullmq";
import { InjectQueue } from "@nestjs/bullmq";
import { Logger, OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Job, Queue } from "bullmq";
import { Model } from "mongoose";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import { GiftCard, GiftCardDocument } from "../schemas/gift-card.schema";

export const EXPIRE_GIFT_CARDS_JOB = "expire_gift_cards";

/**
 * Nightly at 01:00 UTC: set status=expired on active cards past expiresAt.
 * Requirements: 6.4
 */
@Processor(QUEUE_NAMES.SALES_EVENTS)
export class ExpireGiftCardsProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(ExpireGiftCardsProcessor.name);

  constructor(
    @InjectModel(GiftCard.name)
    private readonly giftCardModel: Model<GiftCardDocument>,
    @InjectQueue(QUEUE_NAMES.SALES_EVENTS)
    private readonly salesEventsQueue: Queue,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    const q = this.salesEventsQueue as unknown as {
      upsertJobScheduler?: (
        id: string,
        opts: { pattern: string },
        template: { name: string; data: Record<string, unknown> },
      ) => Promise<unknown>;
    };
    if (typeof q.upsertJobScheduler === "function") {
      await q.upsertJobScheduler(
        EXPIRE_GIFT_CARDS_JOB,
        { pattern: "0 1 * * *" }, // 01:00 UTC nightly
        { name: EXPIRE_GIFT_CARDS_JOB, data: {} },
      );
    }
    this.logger.log("Registered expire-gift-cards nightly job");
  }

  async process(job: Job): Promise<void> {
    if (job.name !== EXPIRE_GIFT_CARDS_JOB) return;

    const result = await this.giftCardModel.updateMany(
      { status: "active", expiresAt: { $lte: new Date() } },
      { $set: { status: "expired" } },
    );
    this.logger.log(`Expired ${result.modifiedCount} gift cards`);
  }
}
