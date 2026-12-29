import { Module, forwardRef } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { MongooseModule } from "@nestjs/mongoose";
import { BullModule } from "@nestjs/bullmq";
import { PaystackProvider } from "./providers/paystack.provider";
import { FlutterwaveProvider } from "./providers/flutterwave.provider";
import { StripeProvider } from "./providers/stripe.provider";
import { paymentProviderRegistryProvider } from "./payment-provider.registry";
import { PaymentsService } from "./payments.service";
import { PaymentRouter } from "./payment-router.service";
import { PaymentsInitController } from "./payments-init.controller";
import { PaymentsWebhookController } from "./payments-webhook.controller";
import { PaymentsStatusController } from "./payments-status.controller";
import { PaymentsRefundController } from "./payments-refund.controller";
import { ProcessWebhookProcessor } from "./processors/process-webhook.processor";
import { ReconcilePendingProcessor } from "./processors/reconcile-pending.processor";
import { Payment, PaymentSchema } from "./schemas/payment.schema";
import { Country, CountrySchema } from "../organisation/schemas/country.schema";
import { Order, OrderSchema } from "../orders/schemas/order.schema";
import { User, UserSchema } from "../auth/schemas/user.schema";
import {
  AccountingPeriod,
  AccountingPeriodSchema,
} from "../accounting/schemas/accounting-period.schema";
import { InventoryModule } from "../inventory/inventory.module";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { CustomRequestsModule } from "../custom-requests/custom-requests.module";
import { EventEmitterModule } from "@nestjs/event-emitter";

/**
 * PaymentsModule — registers the Payment model, all three gateway adapters,
 * wires the provider registry Map, and exposes PaymentsService for use by
 * OrdersModule and future webhook / reconcile processors.
 *
 * Task 23.3 additionally registers the raw-body webhook ingestion controller
 * (POST /payments/webhooks/{paystack|flutterwave|stripe}) and the `payments`
 * BullMQ queue it enqueues ProcessWebhookJob onto.
 *
 * Task 23.4 registers ProcessWebhookProcessor on the `payments` queue worker.
 * It injects ReservationService (exported by InventoryModule) for the
 * five-step stock-commit transaction, AuditService (CoreModule global
 * export), and the NOTIFICATIONS queue for the order_paid / payment_failed
 * email jobs. Order and User schema classes are registered under their
 * canonical model tokens for the processor's read-only recipient and
 * benign-conflict lookups — the same cross-module schema-class pattern used
 * by OrdersModule and InventoryModule.
 *
 * Task 23.5 registers PaymentsStatusController, exposing the read-only
 * GET /payments/:reference/status gateway verification route guarded by
 * the JwtAuthGuard → ScopeGuard → RolesGuard chain with order-owner /
 * in-scope-staff access enforced in PaymentsService.getPaymentStatus().
 *
 * Validates: Requirements 28.3, 28.4, 29.1, 29.2, 30.1, 30.2, 30.3, 30.4, 31.1, 31.2, 31.3
 */
@Module({
  imports: [
    ConfigModule,
    EventEmitterModule,
    MongooseModule.forFeature([
      { name: Payment.name, schema: PaymentSchema },
      { name: Country.name, schema: CountrySchema },
      // Read-only cross-module tokens used by ProcessWebhookProcessor:
      { name: Order.name, schema: OrderSchema },
      { name: User.name, schema: UserSchema },
      // Phase 4: period-close lock model token for PaymentsService
      { name: AccountingPeriod.name, schema: AccountingPeriodSchema },
    ]),
    // Queue registration for @InjectQueue(QUEUE_NAMES.PAYMENTS) inside the
    // webhook ingestion controller — ProcessWebhookJob enqueue (Req 30.3).
    BullModule.registerQueue({ name: QUEUE_NAMES.PAYMENTS }),
    // NOTIFICATIONS queue token for the order_paid / payment_failed email
    // job enqueues inside ProcessWebhookProcessor (Req 30.4).
    BullModule.registerQueue({ name: QUEUE_NAMES.NOTIFICATIONS }),
    // PRODUCTION queue token for the create_production_job enqueue inside
    // ProcessWebhookProcessor after payment confirmation for custom-request
    // orders (Task 8.3 / Requirements 5.2, 5.3).
    BullModule.registerQueue({ name: QUEUE_NAMES.PRODUCTION }),
    // Exports ReservationService for the stock-commit transaction triggered
    // by succeeded payment webhooks (Requirements 22.1–22.3).
    InventoryModule,
    // CustomRequestsModule is imported with forwardRef to break the circular
    // dependency: CustomRequestsModule → PaymentsModule → CustomRequestsModule.
    // ProcessWebhookProcessor calls CustomRequestsService.lock() after payment
    // confirmation for orders with channel = 'custom_request' (Requirement 4.6).
    forwardRef(() => CustomRequestsModule),
  ],
  controllers: [
    PaymentsWebhookController,
    PaymentsStatusController,
    PaymentsRefundController,
    PaymentsInitController,
  ],
  providers: [
    // Gateway adapters
    PaystackProvider,
    FlutterwaveProvider,
    StripeProvider,
    // Registry Map factory
    paymentProviderRegistryProvider,
    // Service
    PaymentsService,
    PaymentRouter,
    // payments-queue worker (Task 23.4)
    ProcessWebhookProcessor,
    // reconcile-pending repeatable sweep worker (Task 23.6)
    ReconcilePendingProcessor,
  ],
  exports: [PaymentsService, PaymentRouter],
})
export class PaymentsModule {}
