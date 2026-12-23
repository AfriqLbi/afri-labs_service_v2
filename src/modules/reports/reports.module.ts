import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { BullModule } from "@nestjs/bullmq";
import { ReportRun, ReportRunSchema } from "./schemas/report-run.schema";
import { Order, OrderSchema } from "../orders/schemas/order.schema";
import {
  StockLevel,
  StockLevelSchema,
} from "../inventory/schemas/stock-level.schema";
import { Transfer, TransferSchema } from "../transfers/schemas/transfer.schema";
import { Variant, VariantSchema } from "../catalogue/schemas/variant.schema";
import { ReportBuilders } from "./services/report-builders/report-builders";
import { ReportsService } from "./services/reports.service";
import { ReportRunProcessor } from "./processors/report-run.processor";
import { ReportsController } from "./controllers/reports.controller";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { NotificationsModule } from "../notifications/notifications.module";

@Module({
  imports: [
    NotificationsModule,
    BullModule.registerQueue({
      name: QUEUE_NAMES.REPORTS,
      defaultJobOptions: { removeOnFail: false },
    }),
    MongooseModule.forFeature([
      { name: ReportRun.name, schema: ReportRunSchema },
      { name: Order.name, schema: OrderSchema },
      { name: StockLevel.name, schema: StockLevelSchema },
      { name: Transfer.name, schema: TransferSchema },
      { name: Variant.name, schema: VariantSchema },
    ]),
  ],
  providers: [ReportBuilders, ReportsService, ReportRunProcessor],
  controllers: [ReportsController],
  exports: [ReportsService],
})
export class ReportsModule {}
