import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { Order, OrderSchema } from "../orders/schemas/order.schema";
import {
  StoreProduct,
  StoreProductSchema,
} from "../catalogue/schemas/store-product.schema";
import {
  MasterProduct,
  MasterProductSchema,
} from "../catalogue/schemas/master-product.schema";
import {
  StockLevel,
  StockLevelSchema,
} from "../inventory/schemas/stock-level.schema";
import { Store, StoreSchema } from "../organisation/schemas/store.schema";
import { AuthModule } from "../auth/auth.module";
import { AnalyticsService } from "./analytics.service";
import { AnalyticsController } from "./analytics.controller";

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Order.name, schema: OrderSchema },
      { name: StoreProduct.name, schema: StoreProductSchema },
      { name: MasterProduct.name, schema: MasterProductSchema },
      { name: StockLevel.name, schema: StockLevelSchema },
      { name: Store.name, schema: StoreSchema },
    ]),
    AuthModule,
  ],
  controllers: [AnalyticsController],
  providers: [AnalyticsService],
  exports: [AnalyticsService],
})
export class AnalyticsModule {}
