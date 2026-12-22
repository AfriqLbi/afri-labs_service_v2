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
import { CreateTransferDto } from "./dto/create-transfer.dto";
import { ShipTransferDto } from "./dto/ship-transfer.dto";
import { ReceiveTransferDto } from "./dto/receive-transfer.dto";
import { ResolveDiscrepancyDto } from "./dto/resolve-discrepancy.dto";
import { TransfersService } from "./transfers.service";

/**
 * TransfersController
 *
 * API route table (design.md § TransfersModule):
 *
 * | Method | Path                               | Role           |
 * |--------|------------------------------------|----------------|
 * | POST   | /transfers                         | store_manager+ |
 * | GET    | /transfers                         | store_manager+ |
 * | GET    | /transfers/:id                     | store_manager+ |
 * | POST   | /transfers/:id/request             | store_manager+ |
 * | POST   | /transfers/:id/approve             | super_admin    |
 * | POST   | /transfers/:id/reject              | super_admin    |
 * | POST   | /transfers/:id/ship                | store_manager+ |
 * | POST   | /transfers/:id/receive             | store_manager+ |
 * | POST   | /transfers/:id/resolve-discrepancy | super_admin    |
 * | DELETE | /transfers/:id                     | —  (HTTP 405)  |
 *
 * Requirements: 1.7
 */
@Controller("transfers")
export class TransfersController {
  constructor(private readonly transfersService: TransfersService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles("store_manager", "country_manager", "super_admin")
  create(@Body() dto: CreateTransferDto, @CurrentUser() ctx: ScopeContext) {
    return this.transfersService.createTransfer(dto, ctx);
  }

  @Get()
  @Roles("store_manager", "country_manager", "super_admin")
  findAll(
    @Query("fromStoreId") fromStoreId: string | undefined,
    @Query("toStoreId") toStoreId: string | undefined,
    @Query("status") status: string | undefined,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.transfersService.findAll({ fromStoreId, toStoreId, status }, ctx);
  }

  @Get(":id")
  @Roles("store_manager", "country_manager", "super_admin")
  findOne(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.transfersService.findById(id);
  }

  @Post(":id/request")
  @Roles("store_manager", "country_manager", "super_admin")
  request(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.transfersService.requestTransfer(id, ctx);
  }

  @Post(":id/approve")
  @Roles("super_admin")
  approve(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.transfersService.approveTransfer(id, ctx);
  }

  @Post(":id/reject")
  @Roles("super_admin")
  reject(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.transfersService.rejectTransfer(id, ctx);
  }

  @Post(":id/ship")
  @Roles("store_manager", "country_manager", "super_admin")
  ship(
    @Param("id") id: string,
    @Body() dto: ShipTransferDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.transfersService.shipTransfer(id, dto, ctx);
  }

  @Post(":id/receive")
  @Roles("store_manager", "country_manager", "super_admin")
  receive(
    @Param("id") id: string,
    @Body() dto: ReceiveTransferDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.transfersService.receiveTransfer(id, dto, ctx);
  }

  @Post(":id/resolve-discrepancy")
  @Roles("super_admin")
  resolveDiscrepancy(
    @Param("id") id: string,
    @Body() dto: ResolveDiscrepancyDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.transfersService.resolveDiscrepancy(id, dto, ctx);
  }

  @Delete(":id")
  delete(): never {
    throw new MethodNotAllowedException("Transfers cannot be deleted");
  }
}
