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
  Query,
} from "@nestjs/common";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CreateStockCountDto } from "./dto/create-stock-count.dto";
import { SubmitLinesDto } from "./dto/submit-lines.dto";
import { StockCountsService } from "./stock-counts.service";

@Controller("stock-counts")
export class StockCountsController {
  constructor(private readonly stockCountsService: StockCountsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles("store_manager", "country_manager", "super_admin")
  create(@Body() dto: CreateStockCountDto, @CurrentUser() ctx: ScopeContext) {
    return this.stockCountsService.createCount(dto, ctx);
  }

  @Get()
  @Roles("store_manager", "country_manager", "super_admin", "store_staff")
  findAll(
    @Query("storeId") storeId: string | undefined,
    @Query("status") status: string | undefined,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.stockCountsService.findAll({ storeId, status }, ctx);
  }

  @Get(":id")
  @Roles("store_manager", "country_manager", "super_admin", "store_staff")
  async findOne(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    const doc = await this.stockCountsService.findById(id);
    return this.stockCountsService.redactForStaff(doc, ctx);
  }

  @Post(":id/start")
  @Roles("store_manager", "country_manager", "super_admin")
  start(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.stockCountsService.startCount(id, ctx);
  }

  @Post(":id/submit-lines")
  @Roles("store_manager", "country_manager", "super_admin", "store_staff")
  submitLines(
    @Param("id") id: string,
    @Body() dto: SubmitLinesDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.stockCountsService.submitLines(id, dto, ctx);
  }

  @Post(":id/submit")
  @Roles("store_manager", "country_manager", "super_admin")
  submit(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.stockCountsService.submitCount(id, ctx);
  }

  @Post(":id/approve")
  @Roles("store_manager", "country_manager", "super_admin")
  approve(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.stockCountsService.approveCount(id, ctx);
  }

  @Delete(":id")
  delete(): never {
    throw new MethodNotAllowedException("Stock counts cannot be deleted");
  }
}
