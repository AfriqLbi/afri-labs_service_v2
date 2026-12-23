import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { Expense, ExpenseSchema } from "./schemas/expense.schema";
import {
  AccountingPeriod,
  AccountingPeriodSchema,
} from "./schemas/accounting-period.schema";
import { Order, OrderSchema } from "../orders/schemas/order.schema";
import { Payment, PaymentSchema } from "../payments/schemas/payment.schema";
import {
  StockMovement,
  StockMovementSchema,
} from "../inventory/schemas/stock-movement.schema";
import { ExpensesService } from "./services/expenses.service";
import { AccountingPeriodsService } from "./services/accounting-periods.service";
import { ExpensesController } from "./controllers/expenses.controller";
import { AccountingPeriodsController } from "./controllers/accounting-periods.controller";
import { NotificationsModule } from "../notifications/notifications.module";

@Module({
  imports: [
    NotificationsModule,
    MongooseModule.forFeature([
      { name: Expense.name, schema: ExpenseSchema },
      { name: AccountingPeriod.name, schema: AccountingPeriodSchema },
      // Cross-module read-only tokens for exportPeriod()
      { name: Order.name, schema: OrderSchema },
      { name: Payment.name, schema: PaymentSchema },
      { name: StockMovement.name, schema: StockMovementSchema },
    ]),
  ],
  providers: [ExpensesService, AccountingPeriodsService],
  controllers: [ExpensesController, AccountingPeriodsController],
  exports: [
    ExpensesService,
    AccountingPeriodsService,
    MongooseModule, // expose AccountingPeriod model token to other modules
  ],
})
export class AccountingModule {}
