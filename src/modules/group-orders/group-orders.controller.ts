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
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiQuery,
} from "@nestjs/swagger";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { GroupOrdersService } from "./group-orders.service";
import {
  CreateGroupOrderDto,
  JoinGroupOrderDto,
  UpdateGroupOrderMemberDto,
} from "./dto/group-order.dto";

@ApiTags("Group Orders")
@Controller("group-orders")
export class GroupOrdersController {
  constructor(private readonly groupOrdersService: GroupOrdersService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles("store_manager", "country_manager", "super_admin")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Create a group order with a shareable join token" })
  @ApiCreatedResponse({ description: "Group order created with joinUrl" })
  create(@Body() dto: CreateGroupOrderDto, @CurrentUser() ctx: ScopeContext) {
    return this.groupOrdersService.createGroupOrder(
      {
        storeId: dto.storeId,
        countryId: dto.countryId,
        name: dto.name,
        eventDate: dto.eventDate ? new Date(dto.eventDate) : null,
        spec: dto.spec,
        deadline: new Date(dto.deadline),
        minQty: dto.minQty,
        payMode: dto.payMode,
      },
      ctx,
    );
  }

  @Get()
  @Roles("store_manager", "country_manager", "super_admin", "store_staff")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "List group orders (store/status filters)" })
  @ApiQuery({ name: "storeId", required: false })
  @ApiQuery({ name: "status", required: false })
  findAll(
    @Query("storeId") storeId: string | undefined,
    @Query("status") status: string | undefined,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.groupOrdersService.findAll({ storeId, status }, ctx);
  }

  @Get("join/:token")
  @ApiOperation({ summary: "Resolve a group order by its public join token" })
  findByToken(@Param("token") token: string) {
    return this.groupOrdersService.findByToken(token);
  }

  @Get(":id")
  @Roles("store_staff", "store_manager", "country_manager", "super_admin")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Get a group order by id" })
  findOne(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.groupOrdersService.findById(id);
  }

  @Post(":id/join")
  @ApiOperation({ summary: "Join a group order as a named member" })
  join(@Param("id") id: string, @Body() dto: JoinGroupOrderDto) {
    return this.groupOrdersService.joinGroupOrder(id, {
      name: dto.name,
      userId: dto.userId,
      guestEmail: dto.guestEmail,
    });
  }

  @Patch(":id/member/:memberId")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Update a member's individual spec" })
  updateMember(
    @Param("id") id: string,
    @Param("memberId") memberId: string,
    @Body() dto: UpdateGroupOrderMemberDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.groupOrdersService.updateMemberSpec(
      id,
      memberId,
      dto.individualSpec,
      ctx,
    );
  }

  @Patch(":id/close")
  @Roles("store_manager", "country_manager", "super_admin")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Close a group order manually" })
  close(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.groupOrdersService.closeManually(id, ctx);
  }

  @Delete(":id")
  @ApiOperation({ summary: "Not allowed — group orders cannot be deleted" })
  delete(): never {
    throw new MethodNotAllowedException("Group orders cannot be deleted");
  }
}
