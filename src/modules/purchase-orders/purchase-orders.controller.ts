import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  MethodNotAllowedException,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CreatePurchaseOrderDto } from "./dto/create-purchase-order.dto";
import { ReceiveStockDto } from "./dto/receive-stock.dto";
import { PurchaseOrdersService } from "./purchase-orders.service";

@Controller("purchase-orders")
export class PurchaseOrdersController {
  constructor(private readonly purchaseOrdersService: PurchaseOrdersService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles("store_manager", "country_manager", "super_admin")
  create(@Body() dto: CreatePurchaseOrderDto, @CurrentUser() ctx: ScopeContext) {
    return this.purchaseOrdersService.createPurchaseOrder(dto, ctx);
  }

  @Get()
  @Roles("store_manager", "country_manager", "super_admin")
  findAll(
    @Query("storeId") storeId: string | undefined,
    @Query("status") status: string | undefined,
    @Query("supplierId") supplierId: string | undefined,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.purchaseOrdersService.findAll({ storeId, status, supplierId }, ctx);
  }

  @Get(":id")
  @Roles("store_manager", "country_manager", "super_admin")
  findOne(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.purchaseOrdersService.findOne(id, ctx);
  }

  @Post(":id/cancel")
  @Roles("store_manager", "country_manager", "super_admin")
  cancel(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.purchaseOrdersService.cancelPurchaseOrder(id, ctx);
  }

  @Post(":id/receive")
  @Roles("store_manager", "country_manager", "super_admin")
  receive(
    @Param("id") id: string,
    @Body() dto: ReceiveStockDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.purchaseOrdersService.receiveStock(id, dto, ctx);
  }

  @Delete(":id")
  delete(): never {
    throw new MethodNotAllowedException("Purchase orders cannot be deleted");
  }
}
