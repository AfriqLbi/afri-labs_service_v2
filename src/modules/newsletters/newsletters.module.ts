import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { BullModule } from "@nestjs/bullmq";
import { ConfigModule, ConfigService } from "@nestjs/config";
import {
  NewsletterCampaign,
  NewsletterCampaignSchema,
} from "./schemas/newsletter-campaign.schema";
import { Segment, SegmentSchema } from "./schemas/segment.schema";
import { User, UserSchema } from "../auth/schemas/user.schema";
import {
  MessageLog,
  MessageLogSchema,
} from "../notifications/schemas/message-log.schema";
import {
  Suppression,
  SuppressionSchema,
} from "../notifications/schemas/suppression.schema";
import {
  ConsentRecord,
  ConsentRecordSchema,
} from "../notifications/schemas/consent-record.schema";
import { SegmentResolverService } from "./services/segment-resolver.service";
import { NewsletterCampaignsService } from "./services/newsletter-campaigns.service";
import { UnsubscribeService } from "./unsubscribe/unsubscribe.service";
import { CampaignSendProcessor } from "./processors/campaign-send.processor";
import { NewsletterCampaignsController } from "./controllers/newsletter-campaigns.controller";
import { SegmentsController } from "./controllers/segments.controller";
import { UnsubscribeController } from "./controllers/unsubscribe.controller";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

export const UNSUBSCRIBE_SECRET_PROVIDER = {
  provide: "UNSUBSCRIBE_SECRET",
  useFactory: (config: ConfigService) => () =>
    (config.get<string>("jwtSecret") as string) ?? "dev-secret",
  inject: [ConfigService],
};

@Module({
  imports: [
    ConfigModule,
    BullModule.registerQueue({
      name: QUEUE_NAMES.CAMPAIGNS,
      defaultJobOptions: { removeOnFail: false },
    }),
    MongooseModule.forFeature([
      { name: NewsletterCampaign.name, schema: NewsletterCampaignSchema },
      { name: Segment.name, schema: SegmentSchema },
      { name: User.name, schema: UserSchema },
      { name: MessageLog.name, schema: MessageLogSchema },
      { name: Suppression.name, schema: SuppressionSchema },
      { name: ConsentRecord.name, schema: ConsentRecordSchema },
    ]),
  ],
  providers: [
    SegmentResolverService,
    NewsletterCampaignsService,
    UNSUBSCRIBE_SECRET_PROVIDER,
    {
      provide: UnsubscribeService,
      inject: ["UNSUBSCRIBE_SECRET"],
      useFactory: (secretProvider: () => string) =>
        new UnsubscribeService(secretProvider, async () => undefined),
    },
    CampaignSendProcessor,
  ],
  controllers: [
    NewsletterCampaignsController,
    SegmentsController,
    UnsubscribeController,
  ],
  exports: [SegmentResolverService, NewsletterCampaignsService],
})
export class NewslettersModule {}
