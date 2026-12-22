import {
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { InjectQueue } from "@nestjs/bullmq";
import { Model, Types } from "mongoose";
import { Queue } from "bullmq";
import {
  NewsletterCampaign,
  NewsletterCampaignDocument,
} from "../schemas/newsletter-campaign.schema";
import { SegmentResolverService } from "./segment-resolver.service";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import { ErrorCode } from "../../../shared/types/error-codes";
import { ScopeContext } from "../../../shared/types/scope-context.types";

export const CAMPAIGN_SEND_JOB_NAME = "send_campaign_batch";
export const CAMPAIGN_TRIGGER_JOB_NAME = "trigger_campaign_send";
export const CAMPAIGN_BATCH_SIZE = 100;

export interface CreateCampaignDto {
  name: string;
  subject: string;
  htmlBody: string;
  templateType: string;
  segmentId?: string | null;
  storeId?: string | null;
  countryId?: string | null;
  companyId?: string;
}

/**
 * NewsletterCampaignsService – campaign lifecycle.
 * Requirements: 42.2, 42.3, 42.4, 42.6, 42.7
 */
@Injectable()
export class NewsletterCampaignsService {
  constructor(
    @InjectModel(NewsletterCampaign.name)
    private readonly campaignModel: Model<NewsletterCampaignDocument>,
    @InjectQueue(QUEUE_NAMES.CAMPAIGNS)
    private readonly campaignsQueue: Queue,
    private readonly segmentResolver: SegmentResolverService,
  ) {}

  async createCampaign(
    dto: CreateCampaignDto,
    ctx: ScopeContext,
  ): Promise<NewsletterCampaignDocument> {
    return this.campaignModel.create({
      name: dto.name,
      subject: dto.subject,
      htmlBody: dto.htmlBody,
      templateType: dto.templateType,
      segmentId: dto.segmentId ? new Types.ObjectId(dto.segmentId) : null,
      storeId: dto.storeId ? new Types.ObjectId(dto.storeId) : null,
      countryId: dto.countryId ? new Types.ObjectId(dto.countryId) : null,
      companyId: new Types.ObjectId(dto.companyId ?? ctx.companyId),
      createdBy: new Types.ObjectId(ctx.userId),
      status: "draft",
    });
  }

  async findAll(ctx: ScopeContext): Promise<NewsletterCampaignDocument[]> {
    const query: Record<string, unknown> = {};
    if (ctx.storeIds?.length)
      query["storeId"] = {
        $in: ctx.storeIds.map((id) => new Types.ObjectId(id)),
      };
    if (ctx.countryIds?.length)
      query["countryId"] = {
        $in: ctx.countryIds.map((id) => new Types.ObjectId(id)),
      };
    return this.campaignModel.find(query).sort({ createdAt: -1 }).exec();
  }

  async findById(id: string): Promise<NewsletterCampaignDocument> {
    const campaign = await this.campaignModel.findById(id).exec();
    if (!campaign) throw new NotFoundException("Campaign not found");
    return campaign;
  }

  async scheduleCampaign(
    id: string,
    scheduledAt: Date,
  ): Promise<NewsletterCampaignDocument> {
    const campaign = await this.findById(id);
    if (campaign.status === "sent") {
      throw new HttpException(
        {
          code: ErrorCode.CAMPAIGN_ALREADY_SENT,
          message: "Campaign was already sent",
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    if (scheduledAt.getTime() <= Date.now()) {
      throw new HttpException(
        {
          code: ErrorCode.VALIDATION_ERROR,
          message: "scheduledAt must be in the future",
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    const delay = scheduledAt.getTime() - Date.now();
    const job = await this.campaignsQueue.add(
      CAMPAIGN_TRIGGER_JOB_NAME,
      { campaignId: id },
      { delay },
    );
    campaign.status = "scheduled";
    campaign.scheduledAt = scheduledAt;
    campaign.scheduledJobId = job?.id ? String(job.id) : null;
    await campaign.save();
    return campaign;
  }

  /** Algorithm 6: batch dispatch. */
  async triggerSend(id: string): Promise<NewsletterCampaignDocument> {
    const campaign = await this.findById(id);
    if (!campaign.segmentId) {
      throw new HttpException(
        {
          code: ErrorCode.VALIDATION_ERROR,
          message: "Campaign has no segment attached",
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    const recipients = await this.segmentResolver.resolve(
      String(campaign.segmentId),
    );
    const batches: string[][] = [];
    for (let i = 0; i < recipients.length; i += CAMPAIGN_BATCH_SIZE) {
      batches.push(recipients.slice(i, i + CAMPAIGN_BATCH_SIZE));
    }
    for (let i = 0; i < batches.length; i++) {
      await this.campaignsQueue.add(CAMPAIGN_SEND_JOB_NAME, {
        campaignId: id,
        recipients: batches[i],
        batchIndex: i,
        totalBatches: batches.length,
      });
    }
    campaign.status = "sending";
    campaign.recipientCount = recipients.length;
    await campaign.save();
    return campaign;
  }

  async cancelCampaign(id: string): Promise<NewsletterCampaignDocument> {
    const campaign = await this.findById(id);
    if (campaign.status === "sending") {
      throw new HttpException(
        {
          code: ErrorCode.CAMPAIGN_SEND_IN_PROGRESS,
          message: "Campaign send is in progress and cannot be cancelled",
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    if (campaign.status === "sent") {
      throw new HttpException(
        {
          code: ErrorCode.CAMPAIGN_ALREADY_SENT,
          message: "Campaign was already sent",
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    if (campaign.status !== "draft" && campaign.status !== "scheduled") {
      throw new HttpException(
        {
          code: ErrorCode.VALIDATION_ERROR,
          message: "Only draft or scheduled campaigns can be cancelled",
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    if (campaign.scheduledJobId) {
      try {
        const job = await this.campaignsQueue.getJob(campaign.scheduledJobId);
        await job?.remove();
      } catch {
        // Job may already be processed — swallow.
      }
    }
    campaign.status = "cancelled";
    await campaign.save();
    return campaign;
  }
}
