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
import { Brand, BrandSchema } from "./schemas/brand.schema";
import { Category, CategorySchema } from "./schemas/category.schema";
import {
  StockItemPrice,
  StockItemPriceSchema,
} from "../pricing/schemas/stock-item-price.schema";
import {
  StockLevel,
  StockLevelSchema,
} from "../inventory/schemas/stock-level.schema";
import {
  StockMovement,
  StockMovementSchema,
} from "../inventory/schemas/stock-movement.schema";
import { Country, CountrySchema } from "../organisation/schemas/country.schema";
import { Store, StoreSchema } from "../organisation/schemas/store.schema";
import { CatalogueController } from "./catalogue.controller";
import { SizeChartController } from "./size-chart.controller";
import {
  CatalogCompatController,
  AdminCatalogCompatController,
  AdminInventoryCompatController,
} from "./catalog-compat.controller";
import { CatalogueService } from "./catalogue.service";
import { SizeChartService } from "./size-chart.service";
import { CatalogCompatService } from "./catalog-compat.service";
import { CloudinaryService } from "./cloudinary.service";
import { MediaController } from "./media.controller";
import { CatalogueCacheService } from "./cache/catalogue-cache.service";
import { AuthModule } from "../auth/auth.module";
import { AnalyticsModule } from "../analytics/analytics.module";

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: MasterProduct.name, schema: MasterProductSchema },
      { name: StoreProduct.name, schema: StoreProductSchema },
      { name: Variant.name, schema: VariantSchema },
      { name: SizeChart.name, schema: SizeChartSchema },
      { name: Brand.name, schema: BrandSchema },
      { name: Category.name, schema: CategorySchema },
      // Cross-module read-only tokens
      { name: StockItemPrice.name, schema: StockItemPriceSchema },
      { name: StockLevel.name, schema: StockLevelSchema },
      { name: StockMovement.name, schema: StockMovementSchema },
      { name: Country.name, schema: CountrySchema },
      { name: Store.name, schema: StoreSchema },
    ]),
    AuthModule,
    AnalyticsModule,
  ],
  controllers: [
    CatalogueController,
    MediaController,
    SizeChartController,
    CatalogCompatController,
    AdminCatalogCompatController,
    AdminInventoryCompatController,
  ],
  providers: [
    CatalogueService,
    SizeChartService,
    CatalogCompatService,
    CloudinaryService,
    CatalogueCacheService,
  ],
  exports: [
    CatalogueService,
    SizeChartService,
    CatalogCompatService,
    CatalogueCacheService,
  ],
})
export class CatalogueModule {}
