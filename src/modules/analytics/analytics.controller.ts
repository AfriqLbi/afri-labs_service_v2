import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { ApiTags, ApiOperation, ApiBearerAuth } from "@nestjs/swagger";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { RolesGuard } from "../auth/guards/roles.guard";
import { ScopeGuard } from "../../core/scope/scope.guard";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { AnalyticsService } from "./analytics.service";

/**
 * Admin dashboard analytics (v1 route shapes under /api/v1):
 *   GET /admin/analytics/metrics
 *   GET /admin/analytics/revenue-series?months=
 *   GET /admin/analytics/category-mix
 *   GET /admin/analytics/top-products
 *   GET /admin/analytics/low-stock
 */
@ApiTags("Admin — Analytics")
@ApiBearerAuth("access-token")
@Controller("admin/analytics")
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get("metrics")
  @Roles(
    "super_admin",
    "country_manager",
    "store_manager",
    "finance",
    "store_staff",
  )
  @ApiOperation({ summary: "Dashboard headline metrics" })
  metrics(@CurrentUser() ctx: ScopeContext) {
    return this.analyticsService.getDashboardMetrics(ctx);
  }

  @Get("revenue-series")
  @Roles("super_admin", "country_manager", "store_manager", "finance")
  @ApiOperation({ summary: "Monthly revenue and order counts" })
  revenueSeries(
    @CurrentUser() ctx: ScopeContext,
    @Query("months") months?: string,
  ) {
    const parsed = months ? parseInt(months, 10) : 7;
    return this.analyticsService.getRevenueSeries(
      ctx,
      Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 36) : 7,
    );
  }

  @Get("category-mix")
  @Roles("super_admin", "country_manager", "store_manager", "finance")
  @ApiOperation({ summary: "Revenue share by product category" })
  categoryMix(@CurrentUser() ctx: ScopeContext) {
    return this.analyticsService.getCategoryMix(ctx);
  }

  @Get("top-products")
  @Roles("super_admin", "country_manager", "store_manager", "finance")
  @ApiOperation({ summary: "Top products by revenue" })
  topProducts(@CurrentUser() ctx: ScopeContext) {
    return this.analyticsService.getTopProducts(ctx);
  }

  @Get("low-stock")
  @Roles("super_admin", "country_manager", "store_manager", "finance")
  @ApiOperation({ summary: "Low-stock variants across scope" })
  lowStock(@CurrentUser() ctx: ScopeContext) {
    return this.analyticsService.getLowStockProducts(ctx);
  }
}
