import {
  Body, Controller, Delete, Get, HttpCode, HttpStatus,
  MethodNotAllowedException, Param, Patch, Post, Query,
} from "@nestjs/common";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { AlterationsService } from "./alterations.service";

@Controller("alterations")
export class AlterationsController {
  constructor(private readonly alterationsService: AlterationsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@Body() dto: any, @CurrentUser() ctx: ScopeContext) {
    return this.alterationsService.createAlteration(dto, ctx);
  }

  @Get()
  @Roles("store_staff", "store_manager", "country_manager", "super_admin", "tailor")
  findAll(
    @Query("storeId") storeId: string | undefined,
    @Query("status") status: string | undefined,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.alterationsService.findAll({ storeId, status }, ctx);
  }

  @Get(":id")
  @Roles("store_staff", "store_manager", "country_manager", "super_admin", "tailor")
  findOne(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.alterationsService.findById(id);
  }

  @Patch(":id/assign")
  @Roles("store_manager", "country_manager", "super_admin")
  assign(@Param("id") id: string, @Body() dto: { staffId: string }, @CurrentUser() ctx: ScopeContext) {
    return this.alterationsService.assignStaff(id, dto.staffId, ctx);
  }

  @Patch(":id/status")
  @Roles("store_staff", "store_manager", "country_manager", "super_admin", "tailor")
  updateStatus(@Param("id") id: string, @Body() dto: { status: string }, @CurrentUser() ctx: ScopeContext) {
    return this.alterationsService.updateStatus(id, dto.status, ctx);
  }

  @Delete(":id")
  delete(): never { throw new MethodNotAllowedException("Alteration requests cannot be deleted"); }
}
