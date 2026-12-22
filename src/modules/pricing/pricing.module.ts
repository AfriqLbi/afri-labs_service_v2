import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import {
  StockItemPrice,
  StockItemPriceSchema,
} from "./schemas/stock-item-price.schema";
import {
  StockLevel,
  StockLevelSchema,
} from "../inventory/schemas/stock-level.schema";
import {
  StoreProduct,
  StoreProductSchema,
} from "../catalogue/schemas/store-product.schema";
import { CatalogueModule } from "../catalogue/catalogue.module";
import { Country, CountrySchema } from "../organisation/schemas/country.schema";
import { PricingService } from "./pricing.service";
import { PriceResolutionService } from "./price-resolution.service";
import { PricingController } from "./pricing.controller";
import { SalesEventsModule } from "../sales-events/sales-events.module";

/**
 * PricingModule
 *
 * Owns the StockItemPrice append-only collection and the PriceResolutionService
 * priority chain.
 *
 * StockLevel is owned by InventoryModule; PricingModule imports the canonical
 * schema class (not the module — no circular dependency) and registers it
 * under the same 'StockLevel' model token so PricingService can read
 * `averageCost` for the belowCost advisory warning (Requirement 17.5).
 *
 * Country is imported from OrganisationModule's schemas directly (read-only
 * usage; no circular dependency since we reference the schema class, not the
 * module).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: StockItemPrice.name, schema: StockItemPriceSchema },
      // Register the canonical StockLevel owned by InventoryModule
      { name: StockLevel.name, schema: StockLevelSchema },
      // Phase 4: StoreProduct token for catalogue cache invalidation
      { name: StoreProduct.name, schema: StoreProductSchema },
      // Country is needed for price-resolution fallback (Step 4)
      { name: Country.name, schema: CountrySchema },
    ]),
    CatalogueModule,
    SalesEventsModule,
  ],
  controllers: [PricingController],
  providers: [PricingService, PriceResolutionService],
  exports: [PricingService, PriceResolutionService],
})
export class PricingModule {}
