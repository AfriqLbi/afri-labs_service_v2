import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import { Job } from "bullmq";
import * as Handlebars from "handlebars";
import { Model } from "mongoose";
import { InjectModel } from "@nestjs/mongoose";
import { ConfigService } from "@nestjs/config";
import { Resend } from "resend";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import {
  NewsletterCampaign,
  NewsletterCampaignDocument,
} from "../schemas/newsletter-campaign.schema";
import {
  MessageLog,
  MessageLogDocument,
} from "../../notifications/schemas/message-log.schema";
import { UnsubscribeService } from "../unsubscribe/unsubscribe.service";
import {
  CAMPAIGN_TRIGGER_JOB_NAME,
  NewsletterCampaignsService,
} from "../services/newsletter-campaigns.service";

export const FRONTEND_URL_TOKEN = "FRONTEND_URL";

export interface CampaignBatchJobData {
  campaignId: string;
  recipients: string[];
  batchIndex: number;
  totalBatches: number;
}

/**
 * CampaignSendProcessor – sends campaign batches via Resend.
 *
 * Per batch:
 *   1. Render newsletter_campaign Handlebars template per recipient with
 *      a personalised unsubscribeUrl.
 *   2. Call Resend batch send API (max 100 per call).
 *   3. Write a MessageLog entry per recipient.
 *   4. After the last batch: set campaign status = sent.
 *
 * Requirements: 42.4, 42.5, 42.8
 */
@Processor(QUEUE_NAMES.CAMPAIGNS)
export class CampaignSendProcessor extends WorkerHost {
  private readonly logger = new Logger(CampaignSendProcessor.name);
  private readonly resend: Resend;
  private readonly marketingFrom: string;
  private readonly frontendUrl: string;

  constructor(
    @InjectModel(NewsletterCampaign.name)
    private readonly campaignModel: Model<NewsletterCampaignDocument>,
    @InjectModel(MessageLog.name)
    private readonly messageLogModel: Model<MessageLogDocument>,
    private readonly unsubscribeService: UnsubscribeService,
    private readonly campaignsService: NewsletterCampaignsService,
    private readonly config: ConfigService,
  ) {
    super();
    this.resend = new Resend(this.config.get<string>("RESEND_API_KEY") ?? "");
    this.marketingFrom = this.config.get<string>(
      "RESEND_MARKETING_FROM",
      "hello@labi.example.com",
    );
    this.frontendUrl = this.config.get<string>(
      FRONTEND_URL_TOKEN,
      "https://labi.example.com",
    );
  }

  async process(job: Job<CampaignBatchJobData>): Promise<void> {
    // Triggered-send job: dispatch trigger, then return
    if (job.name === CAMPAIGN_TRIGGER_JOB_NAME) {
      await this.campaignsService.triggerSend(job.data.campaignId);
      return;
    }
    if (job.name !== "send_campaign_batch") return;

    const { campaignId, recipients, batchIndex, totalBatches } = job.data;
    const campaign = await this.campaignModel.findById(campaignId).exec();
    if (!campaign || campaign.status === "cancelled") return;

    const renderTemplate = Handlebars.compile(campaign.htmlBody);
    const renderSubject = Handlebars.compile(campaign.subject);

    // Build Resend batch payload + per-recipient rendered content
    const resendEmails: Array<{
      from: string;
      to: string;
      subject: string;
      html: string;
    }> = [];

    const idempotencyKeys: string[] = [];
    for (const recipient of recipients) {
      const token = await this.unsubscribeService.generateToken(
        recipient,
        campaignId,
      );
      const unsubscribeUrl = `${this.frontendUrl}/unsubscribe?token=${encodeURIComponent(token)}`;
      const html = renderTemplate({ unsubscribeUrl, email: recipient });
      const subject = renderSubject({ email: recipient });

      resendEmails.push({
        from: this.marketingFrom,
        to: recipient,
        subject,
        html,
      });
      idempotencyKeys.push(
        `campaign:${campaignId}:batch:${batchIndex}:${recipient}`,
      );
    }

    // Send via Resend batch API
    let resendIds: Array<string | null> = new Array(recipients.length).fill(
      null,
    );
    try {
      // Resend batch: send up to 100 at once
      const response = await this.resend.batch.send(resendEmails as any);
      if (Array.isArray((response as any).data)) {
        resendIds = (response as any).data.map(
          (r: { id?: string }) => r.id ?? null,
        );
      }
    } catch (err) {
      this.logger.error(
        `Resend batch send failed for campaign ${campaignId} batch ${batchIndex}: ${String(err)}`,
      );
      // Re-throw so BullMQ keeps the job in the failed set (removeOnFail: false)
      throw err;
    }

    // Write MessageLog entries for every recipient in the batch
    for (let i = 0; i < recipients.length; i++) {
      const idempotencyKey =
        idempotencyKeys[i] ?? `${campaignId}:${batchIndex}:${i}`;
      try {
        await this.messageLogModel.create({
          notificationJobId: String(job.id),
          storeId: campaign.storeId ?? undefined,
          countryId: campaign.countryId ?? undefined,
          recipientEmail: (recipients[i] ?? "").toLowerCase(),
          templateType: "newsletter_campaign",
          idempotencyKey,
          status: "sent",
          resendMessageId: resendIds[i] ?? null,
          sentAt: new Date(),
          createdAt: new Date(),
        });
      } catch {
        // Duplicate key = already logged by a concurrent worker; harmless
      }
    }

    this.logger.log(
      `Campaign ${campaignId} batch ${batchIndex + 1}/${totalBatches} sent to ${recipients.length} recipients`,
    );

    // After the last batch: mark campaign as sent
    if (batchIndex === totalBatches - 1) {
      campaign.status = "sent";
      campaign.sentAt = new Date();
      await campaign.save();
      this.logger.log(`Campaign ${campaignId} fully sent`);
    }
  }
}
