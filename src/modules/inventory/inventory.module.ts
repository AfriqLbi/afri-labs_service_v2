import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { BullModule } from "@nestjs/bullmq";
import {
  StockMovement,
  StockMovementSchema,
} from "./schemas/stock-movement.schema";
import { StockLevel, StockLevelSchema } from "./schemas/stock-level.schema";
import { Reservation, ReservationSchema } from "./schemas/reservation.schema";
import { Counter, CounterSchema } from "./schemas/counter.schema";
import { Store, StoreSchema } from "../organisation/schemas/store.schema";
import { Order, OrderSchema } from "../orders/schemas/order.schema";
import {
  AccountingPeriod,
  AccountingPeriodSchema,
} from "../accounting/schemas/accounting-period.schema";
import { InventoryService } from "./inventory.service";
import { ReservationService } from "./reservation.service";
import { InventoryController } from "./inventory.controller";
import { ReleaseReservationProcessor } from "./processors/release-reservation.processor";
import { SweepExpiredReservationsProcessor } from "./processors/sweep-expired-reservations.processor";
import { LowStockCheckProcessor } from "./processors/low-stock-check.processor";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

/**
 * InventoryModule
 *
 * Owns the stock ledger collections:
 *  - StockMovement (append-only ledger, Requirement 19)
 *  - StockLevel    (derived summary + `available` virtual, Requirement 20)
 *  - Reservation   (oversell-preventing holds, Requirement 21)
 *  - Counter       (atomic per-store daily order-number sequences, Requirement 24.2)
 *
 * The canonical StockLevel model is registered here under the 'StockLevel'
 * token over the 'stock_levels' collection; PricingModule injects the same
 * token for its belowCost advisory read of `averageCost`.
 *
 * Store is imported from OrganisationModule's schemas directly (read-only
 * usage — receiveStock() derives the countryId for stock documents from the
 * owning store; schema-class import avoids a module cycle, same pattern as
 * PricingModule's Country import).
 *
 * ReservationService (Tasks 18.1 / 18.2) implements the transactional
 * reserve() path plus the release() and commit() settlement paths — atomic
 * $expr availability guards, one Reservation document per order line, the
 * delayed ReleaseReservationJob enqueue on the `inventory` queue
 * (Requirements 21.1–21.4), the idempotent release transaction, and the
 * five-step payment-confirmation commit (Requirements 22.1–22.3). It is
 * exported for OrdersService (Task 21) and the payment webhook commit path
 * (Task 23).
 *
 * Order is imported from OrdersModule's schema directly (cross-module
 * schema-class reuse, same pattern as the Store import above and
 * PricingModule's Country import) so commit() can transition the Order
 * paid → confirmed inside its own transaction session — OrderStateService's
 * executor runs outside any caller-provided session and therefore cannot be
 * used for the transactional status write.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: StockMovement.name, schema: StockMovementSchema },
      { name: StockLevel.name, schema: StockLevelSchema },
      { name: Reservation.name, schema: ReservationSchema },
      { name: Counter.name, schema: CounterSchema },
      { name: Store.name, schema: StoreSchema },
      { name: Order.name, schema: OrderSchema },
      // Phase 4: period-close lock model token for stock ledger writes
      { name: AccountingPeriod.name, schema: AccountingPeriodSchema },
    ]),
    // Queue registration for @InjectQueue(QUEUE_NAMES.INVENTORY) inside
    // ReservationService — delayed ReleaseReservationJob (Requirement 21.4).
    // Also registers NOTIFICATIONS queue for LowStockCheckProcessor.
    BullModule.registerQueue({ name: QUEUE_NAMES.INVENTORY }),
    BullModule.registerQueue({ name: QUEUE_NAMES.NOTIFICATIONS }),
  ],
  controllers: [InventoryController],
  providers: [
    InventoryService,
    ReservationService,
    ReleaseReservationProcessor,
    SweepExpiredReservationsProcessor,
    LowStockCheckProcessor,
  ],
  exports: [InventoryService, ReservationService],
})
export class InventoryModule {}
