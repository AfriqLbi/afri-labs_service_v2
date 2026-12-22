import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { BullModule } from "@nestjs/bullmq";
import { GroupOrder, GroupOrderSchema } from "./schemas/group-order.schema";
import { GroupOrdersService } from "./group-orders.service";
import { GroupOrdersController } from "./group-orders.controller";
import { CloseGroupOrderProcessor } from "./processors/close-group-order.processor";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

@Module({
  imports: [
    MongooseModule.forFeature([{ name: GroupOrder.name, schema: GroupOrderSchema }]),
    BullModule.registerQueue({ name: QUEUE_NAMES.INVENTORY }),
  ],
  controllers: [GroupOrdersController],
  providers: [GroupOrdersService, CloseGroupOrderProcessor],
  exports: [GroupOrdersService],
})
export class GroupOrdersModule {}
