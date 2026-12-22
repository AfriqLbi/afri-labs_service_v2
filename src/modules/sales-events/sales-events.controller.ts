import {
  Body, Controller, Delete, Get, HttpCode, HttpStatus,
  MethodNotAllowedException, Param, Patch, Post, Query,
} from "@nestjs/common";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CreateSalesEventDto } from "./dto/create-sales-event.dto";
import { SalesEventsService } from "./sales-events.service";
import { GiftCardService } from "./gift-card.service";

@Controller("sales-events")
export class SalesEventsController {
  constructor(private readonly salesEventsService: SalesEventsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles("super_admin", "country_manager")
  create(@Body() dto: CreateSalesEventDto, @CurrentUser() ctx: ScopeContext) {
    return this.salesEventsService.createEvent(dto, ctx);
  }

  @Get()
  @Roles("store_manager", "country_manager", "super_admin")
  findAll(@Query("status") status: string | undefined, @CurrentUser() ctx: ScopeContext) {
    return this.salesEventsService.findAll({ status }, ctx);
  }

  @Get(":id")
  @Roles("store_manager", "country_manager", "super_admin")
  findOne(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.salesEventsService.findById(id);
  }

  @Patch(":id")
  @Roles("super_admin", "country_manager")
  update(@Param("id") id: string, @Body() dto: Partial<CreateSalesEventDto>, @CurrentUser() ctx: ScopeContext) {
    return this.salesEventsService.updateEvent(id, dto, ctx);
  }

  @Patch(":id/cancel")
  @Roles("super_admin")
  cancel(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.salesEventsService.cancelEvent(id, ctx);
  }

  @Delete(":id")
  delete(): never { throw new MethodNotAllowedException("Sales events cannot be deleted"); }
}

@Controller("gift-cards")
export class GiftCardController {
  constructor(private readonly giftCardService: GiftCardService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles("store_manager", "country_manager", "super_admin")
  issue(
    @Body() dto: { code: string; companyId: string; storeId?: string; countryId?: string; currency: string; initialValue: number; expiresAt?: Date; issuedToCustomerId?: string },
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.giftCardService.issueGiftCard(dto, ctx);
  }

  @Get(":code")
  lookup(@Param("code") code: string) {
    return this.giftCardService.findByCode(code);
  }

  @Post(":code/redeem")
  redeem(@Param("code") code: string, @Body() dto: { appliedAmount: number; orderId: string }) {
    return this.giftCardService.redeemGiftCard(code, dto.appliedAmount, dto.orderId);
  }

  @Patch(":code/void")
  @Roles("super_admin")
  void_(@Param("code") code: string, @CurrentUser() ctx: ScopeContext) {
    return this.giftCardService.voidGiftCard(code, ctx);
  }

  @Delete(":code")
  delete(): never { throw new MethodNotAllowedException("Gift cards cannot be deleted"); }
}
