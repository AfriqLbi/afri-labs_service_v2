import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  MethodNotAllowedException,
  Param,
  Patch,
  Post,
  Body,
  Res,
} from "@nestjs/common";
import { Response } from "express";
import { AccountingPeriodsService } from "../services/accounting-periods.service";
import { CreateAccountingPeriodDto } from "../dto/create-accounting-period.dto";
import { CurrentUser } from "../../../core/scope/current-user.decorator";
import { ScopeContext } from "../../../shared/types/scope-context.types";

/**
 * AccountingPeriodsController – accounting period CRUD + CSV export.
 * Requirements: 50.2, 50.5, 50.6
 */
@Controller("api/v1/accounting/periods")
export class AccountingPeriodsController {
  constructor(private readonly periodsService: AccountingPeriodsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @Body() dto: CreateAccountingPeriodDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.periodsService.createPeriod(dto, ctx);
  }

  @Get()
  findAll(@CurrentUser() ctx: ScopeContext) {
    return this.periodsService.findAll(ctx);
  }

  @Get(":id")
  findOne(@Param("id") id: string) {
    return this.periodsService.findById(id);
  }

  @Patch(":id/close")
  close(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.periodsService.closePeriod(id, ctx.userId, ctx);
  }

  @Patch(":id/reopen")
  reopen(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.periodsService.reopenPeriod(id, ctx.userId, ctx);
  }

  /**
   * GET /api/v1/accounting/periods/:id/export
   * Streams a multi-section CSV covering orders, payments, stock movements
   * and expenses for the period scope and date range.
   * Requirements: 50.5, 50.6
   */
  @Get(":id/export")
  async export(
    @Param("id") id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await this.periodsService.exportPeriod(id);
    res.set({
      "Content-Type": "text/csv",
      "Content-Disposition": `attachment; filename="period-export.csv"`,
    });
    return file;
  }

  @Delete(":id")
  methodNotAllowed(): never {
    throw new MethodNotAllowedException(
      "Hard delete is not supported for accounting periods",
    );
  }
}
