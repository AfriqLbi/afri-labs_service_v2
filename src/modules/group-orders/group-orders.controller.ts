import {
  Body, Controller, Delete, Get, HttpCode, HttpStatus,
  MethodNotAllowedException, Param, Patch, Post, Query,
} from "@nestjs/common";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { GroupOrdersService } from "./group-orders.service";

@Controller("group-orders")
export class GroupOrdersController {
  constructor(private readonly groupOrdersService: GroupOrdersService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles("store_manager", "country_manager", "super_admin")
  create(@Body() dto: any, @CurrentUser() ctx: ScopeContext) {
    return this.groupOrdersService.createGroupOrder(dto, ctx);
  }

  @Get()
  @Roles("store_manager", "country_manager", "super_admin")
  findAll(@Query("storeId") storeId: string | undefined, @Query("status") status: string | undefined, @CurrentUser() ctx: ScopeContext) {
    return this.groupOrdersService.findAll({ storeId, status }, ctx);
  }

  @Get("join/:token")
  findByToken(@Param("token") token: string) {
    return this.groupOrdersService.findByToken(token);
  }

  @Get(":id")
  @Roles("store_staff", "store_manager", "country_manager", "super_admin")
  findOne(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.groupOrdersService.findById(id);
  }

  @Post(":id/join")
  join(@Param("id") id: string, @Body() dto: { name: string; userId?: string; guestEmail?: string }) {
    return this.groupOrdersService.joinGroupOrder(id, dto);
  }

  @Patch(":id/member/:memberId")
  updateMember(
    @Param("id") id: string,
    @Param("memberId") memberId: string,
    @Body() dto: { individualSpec: string },
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.groupOrdersService.updateMemberSpec(id, memberId, dto.individualSpec, ctx);
  }

  @Patch(":id/close")
  @Roles("store_manager", "country_manager", "super_admin")
  close(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.groupOrdersService.closeManually(id, ctx);
  }

  @Delete(":id")
  delete(): never { throw new MethodNotAllowedException("Group orders cannot be deleted"); }
}
