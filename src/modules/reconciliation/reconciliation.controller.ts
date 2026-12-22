import {
  Body, Controller, Delete, Get, MethodNotAllowedException, Param, Patch, Query,
} from "@nestjs/common";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { ReconciliationService } from "./reconciliation.service";

@Controller("settlements")
export class ReconciliationController {
  constructor(private readonly reconciliationService: ReconciliationService) {}

  @Get()
  @Roles("finance", "super_admin")
  findAll(@Query("status") status: string | undefined, @Query("gateway") gateway: string | undefined, @CurrentUser() ctx: ScopeContext) {
    return this.reconciliationService.findAll({ status, gateway }, ctx);
  }

  @Get(":id")
  @Roles("finance", "super_admin")
  findOne(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.reconciliationService.findById(id, ctx);
  }

  @Patch(":id/resolve")
  @Roles("finance", "super_admin")
  resolve(@Param("id") id: string, @Body() dto: { notes: string }, @CurrentUser() ctx: ScopeContext) {
    return this.reconciliationService.resolveSettlement(id, dto.notes, ctx);
  }

  @Delete(":id")
  delete(): never { throw new MethodNotAllowedException("Settlements cannot be deleted"); }
}
