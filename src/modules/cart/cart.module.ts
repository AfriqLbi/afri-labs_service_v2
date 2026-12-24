import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { Cart, CartSchema } from "./schemas/cart.schema";
import { Store, StoreSchema } from "../organisation/schemas/store.schema";
import { CartService } from "./cart.service";
import { CartController } from "./cart.controller";
import { OrdersModule } from "../orders/orders.module";

/**
 * CartModule
 *
 * Owns the `carts` MongoDB collection.
 * Cart items hold variant references and qty only — prices are resolved at
 * checkout time by OrdersService.
 *
 * Store schema class is registered read-only so CartService can resolve a
 * store's countryId when creating a fresh cart during a guest→customer merge.
 *
 * OrdersModule is imported (not just the schema) so CartService can inject
 * OrdersService for the checkout flow.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Cart.name, schema: CartSchema },
      { name: Store.name, schema: StoreSchema },
    ]),
    OrdersModule,
  ],
  controllers: [CartController],
  providers: [CartService],
  exports: [CartService],
})
export class CartModule {}
