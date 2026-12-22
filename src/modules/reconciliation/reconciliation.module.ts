import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { BullModule } from "@nestjs/bullmq";
import { Settlement, SettlementSchema } from "./schemas/settlement.schema";
import { ReconciliationService } from "./reconciliation.service";
import { ReconciliationController } from "./reconciliation.controller";
import { NightlyReconciliationProcessor } from "./processors/nightly-reconciliation.processor";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

@Module({
  imports: [
    MongooseModule.forFeature([{ name: Settlement.name, schema: SettlementSchema }]),
    BullModule.registerQueue({ name: QUEUE_NAMES.RECONCILIATION }),
  ],
  controllers: [ReconciliationController],
  providers: [ReconciliationService, NightlyReconciliationProcessor],
  exports: [ReconciliationService],
})
export class ReconciliationModule {}
