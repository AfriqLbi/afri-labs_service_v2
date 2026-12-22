import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { BullModule } from "@nestjs/bullmq";

import {
  ReturnRequest,
  ReturnRequestSchema,
} from "./schemas/return-request.schema";
import { Order, OrderSchema } from "../orders/schemas/order.schema";
import { Country, CountrySchema } from "../organisation/schemas/country.schema";
import {
  StockLevel,
  StockLevelSchema,
} from "../inventory/schemas/stock-level.schema";
import {
  StockMovement,
  StockMovementSchema,
} from "../inventory/schemas/stock-movement.schema";
import { Payment, PaymentSchema } from "../payments/schemas/payment.schema";
import { User, UserSchema } from "../auth/schemas/user.schema";

import { PaymentsModule } from "../payments/payments.module";

import { ReturnsService } from "./returns.service";
import { ReturnsController } from "./returns.controller";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

/**
 * ReturnsModule
 *
 * Owns the `return_requests` MongoDB collection.
 *
 * Phase 2 responsibilities (design.md § ReturnsModule):
 *   - ReturnRequest lifecycle: requested → approved → item_received →
 *     inspected → resolved | rejected (Requirements 9.1–9.4)
 *   - Eligibility validation against Order status, the Country return
 *     window, and the returnsEnabled feature flag (Requirement 9.2)
 *   - Resolution stock mutations: `return` / `damage` StockMovements plus
 *     the conditional StockLevel.onHand increment (Requirements 9.6, 9.7)
 *   - Refund initiation through PaymentsService.refund() (Requirement 9.5)
 *   - `return_requested` / `return_resolved` notifications (Req 12.7, 12.8)
 *
 * Order, Country, StockLevel, StockMovement, Payment, and User schema
 * classes are registered here under their canonical model tokens — the same
 * cross-module schema pattern used by OrdersModule and PosModule.
 * PaymentsModule is imported for its exported PaymentsService; there is no
 * import path back into ReturnsModule, so no circular dependency arises.
 *
 * No DELETE endpoints are registered — HTTP 405 on any DELETE attempt
 * (Requirement 9.8).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ReturnRequest.name, schema: ReturnRequestSchema },
      { name: Order.name, schema: OrderSchema },
      { name: Country.name, schema: CountrySchema },
      { name: StockLevel.name, schema: StockLevelSchema },
      { name: StockMovement.name, schema: StockMovementSchema },
      { name: Payment.name, schema: PaymentSchema },
      { name: User.name, schema: UserSchema },
    ]),
    PaymentsModule,
    BullModule.registerQueue({ name: QUEUE_NAMES.NOTIFICATIONS }),
  ],
  controllers: [ReturnsController],
  providers: [ReturnsService],
  exports: [ReturnsService],
})
export class ReturnsModule {}
