import {
  Body, Controller, Delete, Get, MethodNotAllowedException, Param, Post,
} from "@nestjs/common";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { StoreCreditService } from "./store-credit.service";

@Controller("customers/:customerId/store-credit")
export class StoreCreditController {
  constructor(private readonly storeCreditService: StoreCreditService) {}

  @Get()
  @Roles("store_staff", "store_manager", "country_manager", "super_admin")
  getBalance(
    @Param("customerId") customerId: string,
    @Body() body: { storeId: string; countryId: string },
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.storeCreditService.getBalance(customerId, body.storeId, body.countryId, ctx);
  }

  @Post("credit")
  @Roles("store_manager", "country_manager", "super_admin")
  credit(
    @Param("customerId") customerId: string,
    @Body() dto: { storeId: string; countryId: string; amount: number; reason: string },
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.storeCreditService.manualCredit(customerId, dto, ctx);
  }

  @Post("redeem")
  redeem(
    @Param("customerId") customerId: string,
    @Body() dto: { storeId: string; countryId: string; amount: number; reason: string; orderId: string | null },
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.storeCreditService.debitBalance(customerId, dto.storeId, dto.countryId, dto.amount, dto.reason, dto.orderId);
  }

  @Delete()
  delete(): never { throw new MethodNotAllowedException("Store credit cannot be deleted"); }
}
