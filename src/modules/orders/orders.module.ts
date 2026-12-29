import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { BullModule } from "@nestjs/bullmq";
import { Order, OrderSchema } from "./schemas/order.schema";
import { Counter, CounterSchema } from "../inventory/schemas/counter.schema";
import {
  StockLevel,
  StockLevelSchema,
} from "../inventory/schemas/stock-level.schema";
import { Store, StoreSchema } from "../organisation/schemas/store.schema";
import { Country, CountrySchema } from "../organisation/schemas/country.schema";
import { Variant, VariantSchema } from "../catalogue/schemas/variant.schema";
import {
  StoreProduct,
  StoreProductSchema,
} from "../catalogue/schemas/store-product.schema";
import { User, UserSchema } from "../auth/schemas/user.schema";
import {
  AccountingPeriod,
  AccountingPeriodSchema,
} from "../accounting/schemas/accounting-period.schema";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { OrderNumberService } from "./order-number.service";
import { OrderStateService } from "./order-state-machine";
import { OrderRoutingService } from "./order-routing.service";
import { OrdersService } from "./orders.service";
import { OrdersController, AdminOrdersController } from "./orders.controller";
import { DeliveryModule } from "../delivery/delivery.module";
import {
  OptionalOrderAuthGuard,
  OrderReadAccessGuard,
  OrderWriteAccessGuard,
} from "./guards/orders-access.guard";
import { PricingModule } from "../pricing/pricing.module";
import { InventoryModule } from "../inventory/inventory.module";
import { AuthModule } from "../auth/auth.module";
import { PaymentsModule } from "../payments/payments.module";

/**
 * OrdersModule
 *
 * Owns the Order collection (`orders`):
 *  - Snapshot lines with frozen monetary values in minor units (Requirement 24.1)
 *  - Unique orderNumber business identifier (Requirement 24.3)
 *  - Optimistic-lock `version` field (Requirement 25.5)
 *  - storeId / countryId index policy (Requirements 38.1, 38.2)
 *
 * Counter is owned by InventoryModule; its canonical schema class is
 * registered here under the same 'Counter' model token so
 * OrderNumberService can atomically $inc the per-store daily sequence
 * (Requirement 24.2).
 *
 * OrderStateMachine (transition rules) and OrderStateService (optimistic-locked
 * transition executor) are exported here for OrdersService and the payments
 * webhook processor (Tasks 21+ / 23).
 *
 * Cross-module schema imports (Variant, StoreProduct, Country) follow the
 * same pattern as PricingModule / InventoryModule: schema-class reuse
 * without creating NestJS module cycles.
 *
 * PricingModule, InventoryModule, and AuthModule are imported as full modules
 * so their exported services (PriceResolutionService, ReservationService,
 * AuthService, JwtService) are available for injection in OrdersService.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Order.name, schema: OrderSchema },
      { name: Counter.name, schema: CounterSchema },
      // Read-only cross-module tokens for OrderRoutingService (Task 21.1):
      { name: StockLevel.name, schema: StockLevelSchema },
      { name: Store.name, schema: StoreSchema },
      // Additional schemas needed by OrdersService (Task 21.2):
      { name: Country.name, schema: CountrySchema },
      { name: Variant.name, schema: VariantSchema },
      { name: StoreProduct.name, schema: StoreProductSchema },
      // User schema-class token for the order_placed notification recipient
      // lookup in OrdersService.createOrder() (Task 21.5 / Requirement 35.1).
      { name: User.name, schema: UserSchema },
      // Phase 4: period-close lock model token for OrdersService
      { name: AccountingPeriod.name, schema: AccountingPeriodSchema },
    ]),
    // NOTIFICATIONS queue token for the order_placed email job enqueue
    // (Task 21.5 / Requirement 35.1). NotificationsModule owns the queue's
    // processors; OrdersModule only enqueues onto it — the same pattern
    // InventoryModule uses for low_stock_alert jobs.
    BullModule.registerQueue({ name: QUEUE_NAMES.NOTIFICATIONS }),
    // Feature modules whose services OrdersService injects
    PricingModule,
    InventoryModule,
    AuthModule,
    // DeliveryModule is imported for AddressValidatorService (optional inject)
    DeliveryModule,
    // PaymentsModule is imported so PaymentRouter is available for
    // OrdersController.payOrder() (v1 compat POST /orders/:id/pay)
    PaymentsModule,
  ],
  providers: [
    OrderNumberService,
    OrderStateService,
    OrderRoutingService,
    OrdersService,
    // Route guards for OrdersController (Task 21.4). JwtService resolves
    // through the AuthModule JwtModule export; ConfigService is global.
    OrderReadAccessGuard,
    OrderWriteAccessGuard,
    OptionalOrderAuthGuard,
  ],
  controllers: [OrdersController, AdminOrdersController],
  exports: [
    OrderNumberService,
    OrderStateService,
    OrderRoutingService,
    OrdersService,
  ],
})
export class OrdersModule {}
