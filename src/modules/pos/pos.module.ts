import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { BullModule } from "@nestjs/bullmq";

import { Order, OrderSchema } from "../orders/schemas/order.schema";
import { Counter, CounterSchema } from "../inventory/schemas/counter.schema";
import {
  StockLevel,
  StockLevelSchema,
} from "../inventory/schemas/stock-level.schema";
import {
  StockMovement,
  StockMovementSchema,
} from "../inventory/schemas/stock-movement.schema";
import { Store, StoreSchema } from "../organisation/schemas/store.schema";
import { Country, CountrySchema } from "../organisation/schemas/country.schema";
import { Variant, VariantSchema } from "../catalogue/schemas/variant.schema";
import {
  StoreProduct,
  StoreProductSchema,
} from "../catalogue/schemas/store-product.schema";
import { User, UserSchema } from "../auth/schemas/user.schema";

import { PricingModule } from "../pricing/pricing.module";
import { OrdersModule } from "../orders/orders.module";

import { PosService } from "./pos.service";
import { PosController } from "./pos.controller";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

/**
 * PosModule
 *
 * Owns the POS (walk-in sales) HTTP surface. It persists Orders with
 * `channel = 'pos'` into the canonical `orders` collection owned by
 * OrdersModule and writes stock through the canonical StockLevel /
 * StockMovement collections owned by InventoryModule — registered here as
 * read/write schema-class tokens under their canonical model names (the same
 * cross-module schema pattern used by OrdersModule and PricingModule).
 *
 * OrdersModule is imported for OrderNumberService; PricingModule for
 * PriceResolutionService. No Reservation model is registered anywhere in
 * this module: POS orders bypass the reservation-expiry pipeline entirely
 * (Requirement 8.3 / Property 8).
 *
 * The `notifications` queue token backs the POS receipt email enqueue
 * (Requirement 8.3 post-transaction step 8).
 *
 * No DELETE endpoints are registered — HTTP 405 on any DELETE attempt
 * (Requirement 8.7).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Order.name, schema: OrderSchema },
      { name: Counter.name, schema: CounterSchema },
      { name: StockLevel.name, schema: StockLevelSchema },
      { name: StockMovement.name, schema: StockMovementSchema },
      { name: Store.name, schema: StoreSchema },
      { name: Country.name, schema: CountrySchema },
      { name: Variant.name, schema: VariantSchema },
      { name: StoreProduct.name, schema: StoreProductSchema },
      { name: User.name, schema: UserSchema },
    ]),
    PricingModule,
    OrdersModule,
    BullModule.registerQueue({ name: QUEUE_NAMES.NOTIFICATIONS }),
  ],
  controllers: [PosController],
  providers: [PosService],
  exports: [PosService],
})
export class PosModule {}
