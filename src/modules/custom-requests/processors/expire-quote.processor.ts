import { Logger } from "@nestjs/common";
import { Processor, WorkerHost } from "@nestjs/bullmq";
import { InjectModel } from "@nestjs/mongoose";
import { Job } from "bullmq";
import { Model, Types } from "mongoose";

import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import { EXPIRE_QUOTE_JOB_NAME } from "../quotes.service";
import { Quote, QuoteDocument } from "../schemas/quote.schema";
import {
  CustomRequest,
  CustomRequestDocument,
} from "../schemas/custom-request.schema";

/** Job data shape produced by QuotesService.sendQuote() (Requirement 4.5). */
export interface ExpireQuoteJobData {
  quoteId: string;
}

/**
 * ExpireQuoteProcessor — `quotes` queue worker (Task 5.4).
 *
 * Handles `expire_quote` delayed jobs enqueued by QuotesService.sendQuote()
 * when a quote is sent. The job fires at the quote's `validUntil` time.
 *
 * Logic (design.md § ExpireQuoteProcessor, Requirement 4.5):
 *   1. Fetch the Quote by jobData.quoteId.
 *   2. If `status !== 'sent'`, skip — the quote was already accepted,
 *      rejected, superseded, or previously expired (idempotent no-op).
 *   3. Set quote `status = 'expired'`.
 *   4. Set the parent CustomRequest `status = 'under_review'`.
 *
 * Errors are intentionally NOT swallowed so that failed jobs surface in the
 * BullMQ failed set (removeOnFail: false, Requirement 40.4).
 */
@Processor(QUEUE_NAMES.QUOTES)
export class ExpireQuoteProcessor extends WorkerHost {
  private readonly logger = new Logger(ExpireQuoteProcessor.name);

  constructor(
    @InjectModel(Quote.name)
    private readonly quoteModel: Model<QuoteDocument>,
    @InjectModel(CustomRequest.name)
    private readonly customRequestModel: Model<CustomRequestDocument>,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name !== EXPIRE_QUOTE_JOB_NAME) {
      // Job routed to this worker but not ours — other processors on the
      // `quotes` queue handle their own job names.
      return;
    }

    const { quoteId } = job.data as ExpireQuoteJobData;

    this.logger.debug(
      `Processing expire_quote job ${job.id}: quoteId=${quoteId}`,
    );

    // ── Step 1: Fetch the quote ───────────────────────────────────────────
    const quote = await this.quoteModel
      .findById(new Types.ObjectId(quoteId))
      .exec();

    if (!quote) {
      // Quote was deleted or never existed — nothing to expire.
      this.logger.warn(
        `expire_quote job ${job.id}: Quote ${quoteId} not found — skipping`,
      );
      return;
    }

    // ── Step 2: Idempotency guard ─────────────────────────────────────────
    // Only expire quotes that are still in the `sent` state. Any other
    // terminal status (accepted, rejected, superseded, expired) means this
    // quote has already been processed; completing without further mutation
    // keeps the job idempotent under redelivery.
    if (quote.status !== "sent") {
      this.logger.debug(
        `expire_quote job ${job.id}: Quote ${quoteId} has status '${quote.status}' — skipping (already processed)`,
      );
      return;
    }

    // ── Step 3: Expire the quote ──────────────────────────────────────────
    await this.quoteModel
      .findByIdAndUpdate(
        new Types.ObjectId(quoteId),
        { $set: { status: "expired" } },
      )
      .exec();

    this.logger.log(`expire_quote job ${job.id}: Quote ${quoteId} expired`);

    // ── Step 4: Transition parent CustomRequest back to 'under_review' ───
    await this.customRequestModel
      .findByIdAndUpdate(
        quote.customRequestId,
        { $set: { status: "under_review" } },
      )
      .exec();

    this.logger.log(
      `expire_quote job ${job.id}: CustomRequest ${String(quote.customRequestId)} set to 'under_review'`,
    );
  }
}
