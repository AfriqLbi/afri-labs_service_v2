import { Module, forwardRef } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { BullModule } from "@nestjs/bullmq";

import {
  CustomRequest,
  CustomRequestSchema,
} from "./schemas/custom-request.schema";
import { Quote, QuoteSchema } from "./schemas/quote.schema";
import { Country, CountrySchema } from "../organisation/schemas/country.schema";
import { Order, OrderSchema } from "../orders/schemas/order.schema";
import { Store, StoreSchema } from "../organisation/schemas/store.schema";
import { User, UserSchema } from "../auth/schemas/user.schema";
import { CustomRequestsService } from "./custom-requests.service";
import { CustomRequestsController } from "./custom-requests.controller";
import { QuotesService } from "./quotes.service";
import { ExpireQuoteProcessor } from "./processors/expire-quote.processor";
import { OptionalCustomAuthGuard } from "./guards/optional-auth.guard";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { OrdersModule } from "../orders/orders.module";
import { PaymentsModule } from "../payments/payments.module";

/**
 * CustomRequestsModule
 *
 * Owns the `custom_requests` and `quotes` MongoDB collections.
 *
 * Phase 2 extensions (design.md § CustomRequestsModule):
 *   - CustomRequest state machine: submitted → under_review → quote_sent →
 *     quote_accepted → in_production → completed; any → cancelled
 *   - Quotes lifecycle with version monotonicity and single-sent invariant
 *     (QuotesService — Task 5.1+)
 *   - Price / measurements lock after payment confirmation
 *   - BullMQ `quotes` queue for delayed expiry jobs (Requirement 4.5)
 *   - BullMQ `notifications` queue for quote_sent notification (Requirement 12.2)
 *
 * Country schema is registered read-only here for the feature-flag validation
 * in CustomRequestsService.submitRequest() (Requirement 3.2).
 *
 * Order, Store, and User schema tokens are registered read-only here for
 * QuotesService.acceptQuote() (Task 5.3): Order creation, store code lookup
 * for orderNumber generation, and customer email lookup for payment initiation.
 *
 * OrdersModule is imported for OrderNumberService (order number generation).
 * PaymentsModule is imported for PaymentsService.initiatePayment() (Req 4.4c).
 *
 * No DELETE endpoints are registered — HTTP 405 on any DELETE attempt
 * (Requirements 3.5, 4.7).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: CustomRequest.name, schema: CustomRequestSchema },
      { name: Quote.name, schema: QuoteSchema },
      // Read-only cross-module token for feature-flag validation
      { name: Country.name, schema: CountrySchema },
      // Read-only cross-module tokens for QuotesService.acceptQuote() (Task 5.3)
      { name: Order.name, schema: OrderSchema },
      { name: Store.name, schema: StoreSchema },
      { name: User.name, schema: UserSchema },
    ]),
    // `quotes` queue token for @InjectQueue(QUEUE_NAMES.QUOTES) in QuotesService.
    // Used to enqueue the `expire_quote` delayed job (Requirement 4.5).
    BullModule.registerQueue({ name: QUEUE_NAMES.QUOTES }),
    // `notifications` queue token for @InjectQueue(QUEUE_NAMES.NOTIFICATIONS)
    // in QuotesService. Used to enqueue the `quote_sent` notification
    // (Requirement 12.2). The queue's processor lives in NotificationsModule.
    BullModule.registerQueue({ name: QUEUE_NAMES.NOTIFICATIONS }),
    // OrdersModule exports OrderNumberService for order number generation
    // in QuotesService.acceptQuote() (Task 5.3).
    OrdersModule,
    // PaymentsModule exports PaymentsService for payment initiation
    // in QuotesService.acceptQuote() (Requirement 4.4c).
    // forwardRef() breaks the circular dependency:
    //   CustomRequestsModule → PaymentsModule → CustomRequestsModule
    forwardRef(() => PaymentsModule),
  ],
  controllers: [CustomRequestsController],
  providers: [
    CustomRequestsService,
    QuotesService,
    ExpireQuoteProcessor,
    OptionalCustomAuthGuard,
  ],
  exports: [CustomRequestsService, QuotesService],
})
export class CustomRequestsModule {}
