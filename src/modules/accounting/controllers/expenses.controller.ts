import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  MethodNotAllowedException,
} from "@nestjs/common";
import { ExpensesService } from "../services/expenses.service";
import { CreateExpenseDto } from "../dto/create-expense.dto";
import { RejectExpenseDto } from "../dto/reject-expense.dto";
import { CurrentUser } from "../../../core/scope/current-user.decorator";
import { ScopeContext } from "../../../shared/types/scope-context.types";

/**
 * ExpensesController – expense CRUD and approval workflow.
 * DELETE returns HTTP 405.
 * Requirements: 49.3, 49.4, 57.3
 */
@Controller("api/v1/expenses")
export class ExpensesController {
  constructor(private readonly expensesService: ExpensesService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() dto: CreateExpenseDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.expensesService.createExpense(dto, ctx);
  }

  @Get()
  async findAll(@CurrentUser() ctx: ScopeContext) {
    return this.expensesService.findAll(ctx);
  }

  @Get(":id")
  async findOne(@Param("id") id: string) {
    return this.expensesService.findById(id);
  }

  @Patch(":id/submit")
  async submit(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.expensesService.submitExpense(id, ctx);
  }

  @Patch(":id/approve")
  async approve(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.expensesService.approveExpense(id, ctx.userId, ctx);
  }

  @Patch(":id/reject")
  async reject(
    @Param("id") id: string,
    @Body() dto: RejectExpenseDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.expensesService.rejectExpense(
      id,
      ctx.userId,
      dto.rejectionReason,
      ctx,
    );
  }

  @Delete(":id")
  methodNotAllowed(): never {
    throw new MethodNotAllowedException(
      "Hard delete is not supported for expenses",
    );
  }
}
