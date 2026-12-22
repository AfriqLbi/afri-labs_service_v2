import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";

import { Transfer, TransferSchema } from "./schemas/transfer.schema";
import { Counter, CounterSchema } from "../inventory/schemas/counter.schema";
import { Store, StoreSchema } from "../organisation/schemas/store.schema";
import {
  StockLevel,
  StockLevelSchema,
} from "../inventory/schemas/stock-level.schema";
import {
  StockMovement,
  StockMovementSchema,
} from "../inventory/schemas/stock-movement.schema";
import { TransfersService } from "./transfers.service";
import { TransfersController } from "./transfers.controller";
import { AuditModule } from "../../core/audit/audit.module";

/**
 * TransfersModule
 *
 * Owns the `transfers` MongoDB collection (Requirement 1.1–1.8).
 *
 * Responsibilities (Phase 3):
 *   - Transfer document lifecycle: draft → requested → approved → shipped →
 *     received → closed | discrepancy | lost (design.md § Transfer Lifecycle)
 *   - super_admin-only approval gate (Requirement 1.6)
 *   - Shipped transaction: `transfer_out` StockMovement + onHand decrement at
 *     source + inTransit increment at destination within a single MongoDB
 *     session (Requirement 1.3)
 *   - Receive transaction: inTransit decrement, onHand increment, weighted-
 *     average cost update, `transfer_in` StockMovement, variance computation
 *     (Requirement 1.4)
 *   - Discrepancy resolution: super_admin accepts or writes off missing units
 *     as a `loss` StockMovement (Requirement 1.5)
 *   - Audit job enqueue on approval (Requirement 1.8)
 *
 * Counter is owned by InventoryModule; its canonical schema class is
 * registered here under the same 'Counter' model token so
 * TransfersService can atomically $inc the per-store daily sequence for
 * transfer reference generation (Requirement 1.2).
 *
 * Store is imported for reference-generation (store.code) and to derive
 * countryId / companyId at creation time.
 *
 * StockLevel and StockMovement are imported from InventoryModule's schemas
 * directly (cross-module schema-class reuse) so shipTransfer() can deduct
 * onHand at the source store and increment inTransit at the destination
 * within a single MongoDB transaction (Requirement 1.3).
 *
 * AuditModule is imported to enqueue the `transfer_approved` and
 * `transfer_shipped` audit jobs (Requirement 1.8).
 *
 * No DELETE endpoint — HTTP 405 (Requirement 1.7).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Transfer.name, schema: TransferSchema },
      { name: Counter.name, schema: CounterSchema },
      { name: Store.name, schema: StoreSchema },
      { name: StockLevel.name, schema: StockLevelSchema },
      { name: StockMovement.name, schema: StockMovementSchema },
    ]),
    AuditModule,
  ],
  providers: [TransfersService],
  controllers: [TransfersController],
  exports: [TransfersService],
})
export class TransfersModule {}
