import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";

import { Supplier, SupplierSchema } from "./schemas/supplier.schema";
import { SuppliersController } from "./suppliers.controller";
import { SuppliersService } from "./suppliers.service";

/**
 * SuppliersModule
 *
 * Owns the `suppliers` MongoDB collection.
 *
 * Phase 3 responsibilities:
 *   - Supplier CRUD: create (super_admin | country_manager), read, update
 *     (super_admin), no hard delete — HTTP 405 (Requirements 3.1 – 3.4)
 *   - Supplier status validation used by PurchaseOrdersModule when creating
 *     a PO (Requirement 3.5)
 *
 * SuppliersService is exported so PurchaseOrdersModule can validate that a
 * referenced supplier is active before creating a PurchaseOrder.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Supplier.name, schema: SupplierSchema },
    ]),
  ],
  controllers: [SuppliersController],
  providers: [SuppliersService],
  exports: [SuppliersService],
})
export class SuppliersModule {}
