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
import { AlterationsService } from "./alterations.service";
import {
  CreateAlterationDto,
  AssignAlterationDto,
  UpdateAlterationStatusDto,
} from "./dto/alteration.dto";

@ApiTags("Alterations")
@Controller("alterations")
export class AlterationsController {
  constructor(private readonly alterationsService: AlterationsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth("access-token")
  @ApiOperation({
    summary: "Create an alteration request against an order line",
  })
  @ApiCreatedResponse({ description: "Alteration request created" })
  create(@Body() dto: CreateAlterationDto, @CurrentUser() ctx: ScopeContext) {
    return this.alterationsService.createAlteration(
      {
        orderId: dto.orderId,
        storeId: dto.storeId,
        countryId: dto.countryId,
        customerId: dto.customerId,
        lineRef: dto.lineRef,
        description: dto.description,
        warrantyExpiresAt: new Date(dto.warrantyExpiresAt),
        measurements: dto.measurements ?? null,
        referenceImageUrls: dto.referenceImageUrls ?? [],
        notes: dto.notes ?? null,
      },
      ctx,
    );
  }

  @Get()
  @Roles(
    "store_staff",
    "store_manager",
    "country_manager",
    "super_admin",
    "tailor",
  )
  @ApiBearerAuth("access-token")
  @ApiOperation({
    summary: "List alteration requests (store/status/customer filters)",
  })
  @ApiQuery({ name: "storeId", required: false })
  @ApiQuery({ name: "status", required: false })
  @ApiQuery({ name: "customerId", required: false })
  findAll(
    @Query("storeId") storeId: string | undefined,
    @Query("status") status: string | undefined,
    @Query("customerId") customerId: string | undefined,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.alterationsService.findAll(
      { storeId, status, customerId },
      ctx,
    );
  }

  @Get(":id")
  @Roles(
    "store_staff",
    "store_manager",
    "country_manager",
    "super_admin",
    "tailor",
  )
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Get an alteration request by id" })
  findOne(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.alterationsService.findById(id);
  }

  @Patch(":id/assign")
  @Roles("store_manager", "country_manager", "super_admin")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Assign staff and move to under_review" })
  assign(
    @Param("id") id: string,
    @Body() dto: AssignAlterationDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.alterationsService.assignStaff(id, dto.staffId, ctx);
  }

  @Patch(":id/status")
  @Roles(
    "store_staff",
    "store_manager",
    "country_manager",
    "super_admin",
    "tailor",
  )
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Transition alteration status" })
  updateStatus(
    @Param("id") id: string,
    @Body() dto: UpdateAlterationStatusDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.alterationsService.updateStatus(id, dto.status, ctx);
  }

  @Delete(":id")
  @ApiOperation({
    summary: "Not allowed — alteration requests cannot be deleted",
  })
  delete(): never {
    throw new MethodNotAllowedException(
      "Alteration requests cannot be deleted",
    );
  }
}
