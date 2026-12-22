import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import {
  Expense,
  ExpenseSchema,
} from "./schemas/expense.schema";
import {
  AccountingPeriod,
  AccountingPeriodSchema,
} from "./schemas/accounting-period.schema";
import { ExpensesService } from "./services/expenses.service";
import { AccountingPeriodsService } from "./services/accounting-periods.service";
import { ExpensesController } from "./controllers/expenses.controller";
import { AccountingPeriodsController } from "./controllers/accounting-periods.controller";

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Expense.name, schema: ExpenseSchema },
      { name: AccountingPeriod.name, schema: AccountingPeriodSchema },
    ]),
  ],
  providers: [ExpensesService, AccountingPeriodsService],
  controllers: [ExpensesController, AccountingPeriodsController],
  exports: [
    ExpensesService,
    AccountingPeriodsService,
    MongooseModule, // expose AccountingPeriod model to other modules
  ],
})
export class AccountingModule {}
