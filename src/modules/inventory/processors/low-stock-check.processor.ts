import { Processor, WorkerHost } from "@nestjs/bullmq";
import { InjectQueue } from "@nestjs/bullmq";
import { Logger, OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Job, Queue } from "bullmq";
import { Model } from "mongoose";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import { StockLevel, StockLevelDocument } from "../schemas/stock-level.schema";

export const LOW_STOCK_CHECK_JOB_NAME = "low-stock-check";
export const LOW_STOCK_ALERT_JOB_NAME = "low_stock_alert";

export interface LowStockAlertData {
  templateType: "low_stock_alert";
  storeId: string;
  variantId: string;
  available: number;
  lowStockThreshold: number;
}

/**
 * LowStockCheckProcessor — inventory queue worker (Task 18.3).
 *
 * Runs every 60 minutes as a repeatable job. Queries all StockLevel documents
 * where `lowStockThreshold != null`, then enqueues a `low_stock_alert`
 * notification job for every level whose `(onHand - reserved) < threshold`.
 *
 * Notification enqueue is fire-and-forget: failures are logged but never
 * re-thrown so a Redis blip cannot stall the check (Requirements 23.1–23.4).
 *
 * The repeatable schedule is registered in onModuleInit() (same pattern as
 * SweepExpiredReservationsProcessor).
 */
@Processor(QUEUE_NAMES.INVENTORY)
export class LowStockCheckProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(LowStockCheckProcessor.name);

  constructor(
    @InjectModel(StockLevel.name)
    private readonly stockLevelModel: Model<StockLevelDocument>,
    @InjectQueue(QUEUE_NAMES.NOTIFICATIONS)
    private readonly notificationsQueue: Queue,
    @InjectQueue(QUEUE_NAMES.INVENTORY)
    private readonly inventoryQueue: Queue,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    // BullMQ v5+: use upsertJobScheduler for repeatable jobs.
    const q = this.inventoryQueue as unknown as {
      upsertJobScheduler?: (
        id: string,
        opts: { every: number },
        template: { name: string; data: Record<string, unknown> },
      ) => Promise<unknown>;
    };
    if (typeof q.upsertJobScheduler === "function") {
      await q.upsertJobScheduler(
        LOW_STOCK_CHECK_JOB_NAME,
        { every: 60 * 60_000 },
        { name: LOW_STOCK_CHECK_JOB_NAME, data: {} },
      );
    }
    this.logger.log("Registered low-stock-check repeatable job (every 60min)");
  }

  async process(job: Job): Promise<void> {
    if (job.name !== LOW_STOCK_CHECK_JOB_NAME) {
      return;
    }

    this.logger.debug(`Running low-stock check (job ${job.id})`);

    // Only consider levels that have a threshold configured.
    const monitored = await this.stockLevelModel
      .find({ lowStockThreshold: { $ne: null } })
      .exec();

    if (monitored.length === 0) {
      this.logger.debug("No monitored stock levels found");
      return;
    }

    let alertCount = 0;

    for (const level of monitored) {
      const available = level.onHand - level.reserved;
      const threshold = level.lowStockThreshold as number;

      if (available >= threshold) {
        // Level is healthy — no alert needed.
        continue;
      }

      const storeId = String(level.storeId);
      const variantId = String(level.variantId);
      const jobId = `${LOW_STOCK_ALERT_JOB_NAME}:${storeId}:${variantId}`;

      const data: LowStockAlertData = {
        templateType: "low_stock_alert",
        storeId,
        variantId,
        available,
        lowStockThreshold: threshold,
      };

      try {
        await this.notificationsQueue.add(LOW_STOCK_ALERT_JOB_NAME, data, {
          jobId,
          removeOnComplete: true,
        });
        alertCount += 1;
        this.logger.log(
          `Enqueued low_stock_alert for store=${storeId} variant=${variantId} ` +
            `(available=${available} < threshold=${threshold})`,
        );
      } catch (err) {
        // Fire-and-forget: log and continue; never rethrow (Requirement 23.4).
        this.logger.error(
          `Failed to enqueue low_stock_alert for store=${storeId} variant=${variantId}: ${String(err)}`,
        );
      }
    }

    this.logger.log(
      `Low-stock check complete — ${alertCount} alert(s) enqueued`,
    );
  }
}
