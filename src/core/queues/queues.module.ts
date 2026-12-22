import { Global, Module } from "@nestjs/common";
import { BullModule } from "@nestjs/bullmq";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { QUEUE_NAMES } from "./queue-names";

const DEFAULT_JOB_OPTIONS = {
  removeOnComplete: true,
  removeOnFail: false,
  attempts: 3,
  backoff: {
    type: "exponential" as const,
    delay: 1000,
  },
};

@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        connection: {
          url: configService.get<string>("redisUrl") as string,
        },
        defaultJobOptions: DEFAULT_JOB_OPTIONS,
      }),
    }),
    BullModule.registerQueue(
      {
        name: QUEUE_NAMES.NOTIFICATIONS,
        defaultJobOptions: { removeOnFail: false },
      },
      {
        name: QUEUE_NAMES.PAYMENTS,
        defaultJobOptions: { removeOnFail: false },
      },
      {
        name: QUEUE_NAMES.INVENTORY,
        defaultJobOptions: { removeOnFail: false },
      },
      { name: QUEUE_NAMES.AUDIT, defaultJobOptions: { removeOnFail: false } },
      { name: QUEUE_NAMES.FX, defaultJobOptions: { removeOnFail: false } },
      { name: QUEUE_NAMES.QUOTES, defaultJobOptions: { removeOnFail: false } },
      {
        name: QUEUE_NAMES.PRODUCTION,
        defaultJobOptions: { removeOnFail: false },
      },
      {
        name: QUEUE_NAMES.SALES_EVENTS,
        defaultJobOptions: { removeOnFail: false },
      },
      {
        name: QUEUE_NAMES.RECONCILIATION,
        defaultJobOptions: { removeOnFail: false },
      },
      // Phase 4
      {
        name: QUEUE_NAMES.CAMPAIGNS,
        defaultJobOptions: { removeOnFail: false },
      },
      {
        name: QUEUE_NAMES.REPORTS,
        defaultJobOptions: { removeOnFail: false },
      },
    ),
  ],
  exports: [BullModule],
})
export class QueuesModule {}
