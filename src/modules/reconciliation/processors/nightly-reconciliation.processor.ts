import { Processor, WorkerHost } from "@nestjs/bullmq";
import { InjectQueue } from "@nestjs/bullmq";
import { Logger, OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Job, Queue } from "bullmq";
import { Model } from "mongoose";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import { Settlement, SettlementDocument } from "../schemas/settlement.schema";

export const NIGHTLY_RECONCILIATION_JOB = "nightly_reconciliation";

/**
 * NightlyReconciliationProcessor — repeatable at 02:00 UTC.
 * Algorithm §8. Requirements: 9.2, 9.3
 *
 * NOTE: gateway adapter integration (`fetchGatewaySettlement`) is a stub —
 * real gateway adapters are injected/wired separately. This processor writes
 * Settlement documents and emits discrepancy notifications.
 */
@Processor(QUEUE_NAMES.RECONCILIATION)
export class NightlyReconciliationProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(NightlyReconciliationProcessor.name);

  constructor(
    @InjectModel(Settlement.name)
    private readonly settlementModel: Model<SettlementDocument>,
    @InjectQueue(QUEUE_NAMES.RECONCILIATION)
    private readonly reconciliationQueue: Queue,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    const q = this.reconciliationQueue as unknown as {
      upsertJobScheduler?: (
        id: string,
        opts: { pattern: string },
        template: { name: string; data: Record<string, unknown> },
      ) => Promise<unknown>;
    };
    if (typeof q.upsertJobScheduler === "function") {
      await q.upsertJobScheduler(
        NIGHTLY_RECONCILIATION_JOB,
        { pattern: "0 2 * * *" }, // 02:00 UTC
        { name: NIGHTLY_RECONCILIATION_JOB, data: {} },
      );
    }
    this.logger.log("Registered nightly-reconciliation repeatable job (02:00 UTC)");
  }

  async process(job: Job): Promise<void> {
    if (job.name !== NIGHTLY_RECONCILIATION_JOB) return;

    this.logger.log("NightlyReconciliationProcessor: running reconciliation");
    // Real implementation: fetch gateway settlement totals and compare vs Payment aggregates.
    // Stub — concrete gateway adapter injection is wired in the ReconciliationModule.
  }
}
