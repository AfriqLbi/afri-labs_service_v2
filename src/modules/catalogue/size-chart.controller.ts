import {
  Body,
  Controller,
  Get,
  Param,
  Put,
  Query,
} from "@nestjs/common";
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiQuery,
} from "@nestjs/swagger";
import { SizeChartService } from "./size-chart.service";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Public } from "../../shared/decorators/public.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";

/**
 * SizeChartController — per-country attribute schema for variants.
 *
 * Routes:
 *   PUT  /size-charts                       — country_manager+ upserts a chart
 *   GET  /size-charts/:countryId            — public chart read (storefront size guide)
 */
@ApiTags("Size Charts")
@Controller("size-charts")
export class SizeChartController {
  constructor(private readonly sizeChartService: SizeChartService) {}

  @Put()
  @Roles("super_admin", "country_manager", "store_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Upsert the size chart for a country/category" })
  @ApiOkResponse({ description: "Upserted size chart" })
  upsertChart(@Body() dto: Parameters<SizeChartService["upsertChart"]>[0]) {
    return this.sizeChartService.upsertChart(dto);
  }

  @Get(":countryId")
  @Public()
  @ApiOperation({ summary: "Get the size chart for a country (public)" })
  @ApiQuery({ name: "category", required: false })
  getChart(
    @Param("countryId") countryId: string,
    @Query("category") category?: string,
  ) {
    return this.sizeChartService.getChart(countryId, category);
  }
}
