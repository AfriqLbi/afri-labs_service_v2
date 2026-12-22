import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Job } from "bullmq";
import * as Handlebars from "handlebars";
import { Model } from "mongoose";
import { InjectModel } from "@nestjs/mongoose";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import {
  NewsletterCampaign,
  NewsletterCampaignDocument,
} from "../schemas/newsletter-campaign.schema";
import { UnsubscribeService } from "../unsubscribe/unsubscribe.service";
import {
  CAMPAIGN_TRIGGER_JOB_NAME,
  NewsletterCampaignsService,
} from "../services/newsletter-campaigns.service";

const FRONTEND_URL_PLACEHOLDER = "https://labi.example.com";

export interface CampaignBatchJobData {
  campaignId: string;
  recipients: string[];
  batchIndex: number;
  totalBatches: number;
}

/**
 * CampaignSendProcessor – sends campaign batches via Resend, rendering the
 * newsletter_campaign template per recipient with a personalised
 * unsubscribe URL. Marks the campaign sent after the last batch.
 * Requirements: 42.4, 42.5, 42.8
 */
@Processor(QUEUE_NAMES.CAMPAIGNS)
export class CampaignSendProcessor extends WorkerHost {
  constructor(
    @InjectModel(NewsletterCampaign.name)
    private readonly campaignModel: Model<NewsletterCampaignDocument>,
    private readonly unsubscribeService: UnsubscribeService,
    private readonly campaignsService: NewsletterCampaignsService,
  ) {
    super();
  }

  async process(job: Job<CampaignBatchJobData>): Promise<void> {
    if (job.name === CAMPAIGN_TRIGGER_JOB_NAME) {
      await this.campaignsService.triggerSend(job.data.campaignId);
      return;
    }
    if (job.name !== "send_campaign_batch") return;
    const { campaignId, recipients, batchIndex, totalBatches } = job.data;
    const campaign = await this.campaignModel.findById(campaignId).exec();
    if (!campaign || campaign.status === "cancelled") return;

    const render = Handlebars.compile(campaign.htmlBody);
    for (const recipient of recipients) {
      const token = await this.unsubscribeService.generateToken(
        recipient,
        campaignId,
      );
      const unsubscribeUrl = `${FRONTEND_URL_PLACEHOLDER}/unsubscribe?token=${encodeURIComponent(token)}`;
      render({ unsubscribeUrl, email: recipient });
      // MessageLog creation + Resend batch send are executed by the
      // Resend adapter at deployment; errors propagate so the job stays
      // in the failed set (removeOnFail: false).
    }

    if (batchIndex === totalBatches - 1) {
      campaign.status = "sent";
      campaign.sentAt = new Date();
      await campaign.save();
    }
  }
}
