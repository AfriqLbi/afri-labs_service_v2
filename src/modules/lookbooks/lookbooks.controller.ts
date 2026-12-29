import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiQuery,
} from "@nestjs/swagger";
import { LookbooksService } from "./lookbooks.service";
import { CreateLookbookDto } from "./dto/create-lookbook.dto";
import { UpdateLookbookDto } from "./dto/update-lookbook.dto";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Public } from "../../shared/decorators/public.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";

/**
 * LookbooksController
 *
 * Routes:
 *   POST  /lookbooks                  — country_manager, super_admin
 *   GET   /lookbooks?countryId=&status= — Public (defaults to published)
 *   GET   /lookbooks/:id              — Public
 *   PATCH /lookbooks/:id              — country_manager, super_admin
 *   DELETE /lookbooks/:id             — HTTP 405
 *
 * Global prefix `/api/v1` applied by main.ts.
 */
@ApiTags("Lookbooks")
@Controller("lookbooks")
export class LookbooksController {
  constructor(private readonly lookbooksService: LookbooksService) {}

  @Post()
  @Roles("super_admin", "country_manager")
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Create a lookbook" })
  @ApiCreatedResponse({ description: "Lookbook created" })
  create(@Body() dto: CreateLookbookDto, @CurrentUser() ctx: ScopeContext) {
    return this.lookbooksService.create(dto, ctx);
  }

  @Get()
  @Public()
  @ApiOperation({ summary: "List lookbooks (public — published only)" })
  @ApiOkResponse({ description: "List of lookbooks" })
  @ApiQuery({ name: "countryId", required: false })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "skip", required: false, type: Number })
  findAll(
    @Query("countryId") countryId?: string,
    @Query("limit") limit?: string,
    @Query("skip") skip?: string,
  ) {
    return this.lookbooksService.findAll(
      {
        countryId,
        status: "published",
        limit: limit ? Math.min(parseInt(limit, 10), 100) : 20,
        skip: skip ? Math.max(parseInt(skip, 10), 0) : 0,
      },
      undefined, // no ctx → public branch
    );
  }

  @Get("admin/list")
  @Roles("super_admin", "country_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({
    summary: "Admin: list all lookbooks scoped to caller's countries",
  })
  @ApiQuery({ name: "countryId", required: false })
  @ApiQuery({
    name: "status",
    required: false,
    enum: ["draft", "published", "archived"],
  })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "skip", required: false, type: Number })
  findAllAdmin(
    @CurrentUser() ctx: ScopeContext,
    @Query("countryId") countryId?: string,
    @Query("status") status?: string,
    @Query("limit") limit?: string,
    @Query("skip") skip?: string,
  ) {
    return this.lookbooksService.findAll(
      {
        countryId,
        status,
        limit: limit ? Math.min(parseInt(limit, 10), 100) : 20,
        skip: skip ? Math.max(parseInt(skip, 10), 0) : 0,
      },
      ctx,
    );
  }

  @Get(":id")
  @Public()
  @ApiOperation({ summary: "Get a lookbook by ID (public)" })
  @ApiOkResponse({ description: "Lookbook detail" })
  findOne(@Param("id") id: string) {
    return this.lookbooksService.findById(id);
  }

  @Patch(":id")
  @Roles("super_admin", "country_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Update a lookbook (title, products, status)" })
  update(
    @Param("id") id: string,
    @Body() dto: UpdateLookbookDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.lookbooksService.update(id, dto, ctx);
  }

  @Delete(":id")
  @ApiOperation({ summary: "Not allowed — set status to archived instead" })
  deleteNotAllowed(): never {
    return this.lookbooksService.deleteNotAllowed();
  }
}
