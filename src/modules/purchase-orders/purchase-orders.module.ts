import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";

import {
  PurchaseOrder,
  PurchaseOrderSchema,
} from "./schemas/purchase-order.schema";
import {
  StockLevel,
  StockLevelSchema,
} from "../inventory/schemas/stock-level.schema";
import {
  StockMovement,
  StockMovementSchema,
} from "../inventory/schemas/stock-movement.schema";
import { PurchaseOrdersService } from "./purchase-orders.service";
import { PurchaseOrdersController } from "./purchase-orders.controller";
import { SuppliersModule } from "../suppliers/suppliers.module";
import { AuditModule } from "../../core/audit/audit.module";

/**
 * PurchaseOrdersModule
 *
 * Owns the `purchaseorders` MongoDB collection.
 *
 * Phase 3 responsibilities:
 *   - PO lifecycle: create (store_manager+), update (draft only), cancel
 *     (store_manager+, from draft or sent), receive stock (store_manager+)
 *     (Requirements 4.1 – 4.4)
 *   - receive transaction: writes StockMovements, increments StockLevel.onHand,
 *     updates averageCost using the weighted-average formula,
 *     enqueues audit job `po_stock_received` (Requirement 4.3, 4.5)
 *   - Supplier status validation via SuppliersModule (Requirement 3.5)
 *   - No hard delete — DELETE returns HTTP 405 (Requirement 4.4)
 *
 * StockLevel and StockMovement schemas are registered here (cross-module
 * schema-class reuse from InventoryModule) so PurchaseOrdersService can
 * perform inventory mutations inside a MongoDB transaction without coupling
 * to InventoryModule (Requirement 4.3).
 *
 * AuditModule is imported to enqueue the `po_stock_received` audit job
 * (Requirement 4.5).
 *
 * PurchaseOrdersService is exported so other modules (e.g. analytics) can
 * query PO data without coupling to the collection directly.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PurchaseOrder.name, schema: PurchaseOrderSchema },
      { name: StockLevel.name, schema: StockLevelSchema },
      { name: StockMovement.name, schema: StockMovementSchema },
    ]),
    SuppliersModule, // provides SuppliersService for supplier status validation (Requirement 3.5)
    AuditModule, // provides AuditService for po_stock_received job (Requirement 4.5)
  ],
  controllers: [PurchaseOrdersController],
  providers: [PurchaseOrdersService],
  exports: [PurchaseOrdersService, MongooseModule],
})
export class PurchaseOrdersModule {}
