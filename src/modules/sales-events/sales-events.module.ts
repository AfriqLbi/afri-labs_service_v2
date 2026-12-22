import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { BullModule } from "@nestjs/bullmq";
import { SalesEvent, SalesEventSchema } from "./schemas/sales-event.schema";
import { GiftCard, GiftCardSchema } from "./schemas/gift-card.schema";
import { SalesEventsService } from "./sales-events.service";
import { GiftCardService } from "./gift-card.service";
import { DiscountCalculatorService } from "./discount-calculator.service";
import { SalesEventsController, GiftCardController } from "./sales-events.controller";
import { StartSalesEventProcessor } from "./processors/start-sales-event.processor";
import { EndSalesEventProcessor } from "./processors/end-sales-event.processor";
import { ExpireGiftCardsProcessor } from "./processors/expire-gift-cards.processor";
import { AuditModule } from "../../core/audit/audit.module";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SalesEvent.name, schema: SalesEventSchema },
      { name: GiftCard.name, schema: GiftCardSchema },
    ]),
    BullModule.registerQueue({ name: QUEUE_NAMES.SALES_EVENTS }),
    AuditModule,
  ],
  controllers: [SalesEventsController, GiftCardController],
  providers: [
    SalesEventsService,
    GiftCardService,
    DiscountCalculatorService,
    StartSalesEventProcessor,
    EndSalesEventProcessor,
    ExpireGiftCardsProcessor,
  ],
  exports: [SalesEventsService, GiftCardService, DiscountCalculatorService],
})
export class SalesEventsModule {}
