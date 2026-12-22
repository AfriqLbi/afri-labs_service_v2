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
import { CatalogueController } from "./catalogue.controller";
import { CatalogueService } from "./catalogue.service";
import { CloudinaryService } from "./cloudinary.service";
import { MediaController } from "./media.controller";
import { CatalogueCacheService } from "./cache/catalogue-cache.service";

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: MasterProduct.name, schema: MasterProductSchema },
      { name: StoreProduct.name, schema: StoreProductSchema },
      { name: Variant.name, schema: VariantSchema },
    ]),
  ],
  controllers: [CatalogueController, MediaController],
  providers: [CatalogueService, CloudinaryService, CatalogueCacheService],
  exports: [CatalogueService, CatalogueCacheService],
})
export class CatalogueModule {}
