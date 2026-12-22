import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  MethodNotAllowedException,
  Param,
  Post,
} from "@nestjs/common";
import {
  ReportsService,
  RequestReportDto,
} from "../services/reports.service";
import { CurrentUser } from "../../../core/scope/current-user.decorator";
import { ScopeContext } from "../../../shared/types/scope-context.types";

/**
 * ReportsController – request and poll CSV report runs.
 * Requirements: 48.2, 48.5, 48.6, 57.3
 */
@Controller("api/v1/reports")
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  request(
    @Body() dto: RequestReportDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.reportsService.requestReport(dto, ctx);
  }

  @Get()
  findAll(@CurrentUser() ctx: ScopeContext) {
    return this.reportsService.findAll(ctx);
  }

  @Get(":id")
  findOne(@Param("id") id: string) {
    return this.reportsService.findById(id);
  }

  @Delete(":id")
  methodNotAllowed(): never {
    throw new MethodNotAllowedException(
      "Hard delete is not supported for report runs",
    );
  }
}
