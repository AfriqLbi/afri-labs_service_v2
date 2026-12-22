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
import { AccountingPeriodsService } from "../services/accounting-periods.service";
import { CreateAccountingPeriodDto } from "../dto/create-accounting-period.dto";
import { CurrentUser } from "../../../core/scope/current-user.decorator";
import { ScopeContext } from "../../../shared/types/scope-context.types";

/**
 * AccountingPeriodsController – accounting period CRUD.
 * Requirements: 50.2, 50.5, 50.6
 */
@Controller("api/v1/accounting/periods")
export class AccountingPeriodsController {
  constructor(
    private readonly periodsService: AccountingPeriodsService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() dto: CreateAccountingPeriodDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.periodsService.createPeriod(dto, ctx);
  }

  @Get()
  async findAll(@CurrentUser() ctx: ScopeContext) {
    return this.periodsService.findAll(ctx);
  }

  @Get(":id")
  async findOne(@Param("id") id: string) {
    return this.periodsService.findById(id);
  }

  @Patch(":id/close")
  async close(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.periodsService.closePeriod(id, ctx.userId, ctx);
  }

  @Patch(":id/reopen")
  async reopen(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.periodsService.reopenPeriod(id, ctx.userId, ctx);
  }

  @Delete(":id")
  methodNotAllowed(): never {
    throw new MethodNotAllowedException(
      "Hard delete is not supported for accounting periods",
    );
  }
}
