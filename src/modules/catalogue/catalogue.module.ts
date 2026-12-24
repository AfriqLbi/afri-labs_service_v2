import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import {
  MasterProduct,
  MasterProductSchema,
} from "./schemas/master-product.schema";
import {
  StoreProduct,
  StoreProductSchema,
} from "./schemas/store-product.schema";
import { Variant, VariantSchema } from "./schemas/variant.schema";
import { SizeChart, SizeChartSchema } from "./schemas/size-chart.schema";
import {
  StockItemPrice,
  StockItemPriceSchema,
} from "../pricing/schemas/stock-item-price.schema";
import {
  StockLevel,
  StockLevelSchema,
} from "../inventory/schemas/stock-level.schema";
import { CatalogueController } from "./catalogue.controller";
import { SizeChartController } from "./size-chart.controller";
import { CatalogueService } from "./catalogue.service";
import { SizeChartService } from "./size-chart.service";
import { CloudinaryService } from "./cloudinary.service";
import { MediaController } from "./media.controller";
import { CatalogueCacheService } from "./cache/catalogue-cache.service";

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: MasterProduct.name, schema: MasterProductSchema },
      { name: StoreProduct.name, schema: StoreProductSchema },
      { name: Variant.name, schema: VariantSchema },
      { name: SizeChart.name, schema: SizeChartSchema },
      // Cross-module read-only tokens for price + stock enrichment
      { name: StockItemPrice.name, schema: StockItemPriceSchema },
      { name: StockLevel.name, schema: StockLevelSchema },
    ]),
  ],
  controllers: [CatalogueController, MediaController, SizeChartController],
  providers: [
    CatalogueService,
    SizeChartService,
    CloudinaryService,
    CatalogueCacheService,
  ],
  exports: [CatalogueService, SizeChartService, CatalogueCacheService],
})
export class CatalogueModule {}
