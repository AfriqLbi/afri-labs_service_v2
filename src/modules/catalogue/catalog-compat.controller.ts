import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiQuery,
} from "@nestjs/swagger";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { RolesGuard } from "../auth/guards/roles.guard";
import { ScopeGuard } from "../../core/scope/scope.guard";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { Public } from "../../shared/decorators/public.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CatalogCompatService } from "./catalog-compat.service";
import { AnalyticsService } from "../analytics/analytics.service";

/** Public storefront catalog — v1 URL shapes. */
@ApiTags("Catalog")
@Controller("catalog")
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class CatalogCompatController {
  constructor(private readonly compat: CatalogCompatService) {}

  @Public()
  @Get("products")
  @ApiOperation({ summary: "List products for the resolved country store" })
  @ApiQuery({ name: "companyId", required: false })
  @ApiQuery({ name: "country", required: false })
  listProducts(
    @Headers("x-company-id") companyHeader: string | undefined,
    @Headers("x-country") countryHeader: string | undefined,
    @Query("companyId") companyQuery: string | undefined,
    @Query("country") countryQuery: string | undefined,
    @Query("q") q?: string,
    @Query("categorySlug") categorySlug?: string,
    @Query("tag") tag?: string,
    @Query("min") min?: string,
    @Query("max") max?: string,
    @Query("inStock") inStock?: string,
    @Query("sort") sort?: string,
    @Query("page") page?: string,
    @Query("limit") limit?: string,
  ) {
    return this.compat.listProducts(
      companyHeader ?? companyQuery,
      countryHeader ?? countryQuery,
      {
        q,
        categorySlug,
        tag,
        min: min !== undefined ? Number(min) : undefined,
        max: max !== undefined ? Number(max) : undefined,
        inStock: inStock === "true",
        sort,
        page: page !== undefined ? Number(page) : undefined,
        limit: limit !== undefined ? Number(limit) : undefined,
      },
    );
  }

  @Public()
  @Get("products/:slug")
  @ApiOperation({ summary: "Get product detail and similar products" })
  getProduct(
    @Headers("x-company-id") companyHeader: string | undefined,
    @Headers("x-country") countryHeader: string | undefined,
    @Query("companyId") companyQuery: string | undefined,
    @Query("country") countryQuery: string | undefined,
    @Param("slug") slug: string,
  ) {
    return this.compat.getProduct(
      companyHeader ?? companyQuery,
      countryHeader ?? countryQuery,
      slug,
    );
  }

  @Public()
  @Get("categories")
  @ApiOperation({ summary: "List storefront categories" })
  listCategories(@Query("type") type?: "category" | "section") {
    return this.compat.listCategories(type);
  }

  @Public()
  @Get("categories/:slug")
  @ApiOperation({ summary: "Get one storefront category" })
  getCategory(@Param("slug") slug: string) {
    return this.compat.getCategory(slug);
  }

  @Public()
  @Get("brands")
  @ApiOperation({ summary: "List storefront brands" })
  listBrands() {
    return this.compat.listBrands();
  }
}

/** Admin catalog — v1 URL shapes. */
@ApiTags("Admin — Catalog")
@ApiBearerAuth("access-token")
@Controller()
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class AdminCatalogCompatController {
  constructor(private readonly compat: CatalogCompatService) {}

  @Get("admin/catalog/products")
  @Roles(
    "super_admin",
    "country_manager",
    "store_manager",
    "store_staff",
    "finance",
  )
  @ApiOperation({ summary: "List products for the admin catalogue screen" })
  listProducts(
    @Headers("x-company-id") companyHeader: string | undefined,
    @Headers("x-country") countryHeader: string | undefined,
    @Query("companyId") companyQuery: string | undefined,
    @Query("country") countryQuery: string | undefined,
    @Query("q") q?: string,
    @Query("status") status?: string,
    @Query("page") page?: string,
    @Query("limit") limit?: string,
  ) {
    return this.compat.listProducts(
      companyHeader ?? companyQuery,
      countryHeader ?? countryQuery,
      {
        q,
        status,
        page: page !== undefined ? Number(page) : undefined,
        limit: limit !== undefined ? Number(limit) : undefined,
      },
    );
  }

  @Post("admin/catalog/products")
  @Roles("super_admin", "country_manager", "store_manager")
  @HttpCode(HttpStatus.CREATED)
  createProduct(
    @Headers("x-company-id") companyHeader: string | undefined,
    @Headers("x-country") countryHeader: string | undefined,
    @Body() dto: Record<string, unknown>,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.compat.createProduct(companyHeader, countryHeader, dto, ctx);
  }

  @Patch("admin/catalog/products/:id")
  @Roles("super_admin", "country_manager", "store_manager")
  updateProduct(
    @Param("id") id: string,
    @Body() dto: Record<string, unknown>,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.compat.updateProduct(id, dto, ctx);
  }

  @Delete("admin/catalog/products/:id")
  @Roles("super_admin", "country_manager", "store_manager")
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteProduct(@Param("id") id: string) {
    await this.compat.archiveProduct(id);
  }

  @Patch("admin/catalog/products/:id/tags/:tag")
  @Roles("super_admin", "country_manager", "store_manager")
  toggleTag(@Param("id") id: string, @Param("tag") tag: string) {
    return this.compat.toggleTag(id, tag);
  }

  @Get("admin/catalog/brands")
  @Roles("super_admin", "country_manager", "store_manager", "store_staff")
  listBrands() {
    return this.compat.listBrands();
  }

  @Post("admin/catalog/brands")
  @Roles("super_admin", "country_manager", "store_manager")
  @HttpCode(HttpStatus.CREATED)
  createBrand(@Body() dto: { name: string; logoUrl?: string }) {
    return this.compat.createBrand(dto);
  }

  @Patch("admin/catalog/brands/:id")
  @Roles("super_admin", "country_manager", "store_manager")
  updateBrand(
    @Param("id") id: string,
    @Body() dto: Partial<{ name: string; logoUrl: string }>,
  ) {
    return this.compat.updateBrand(id, dto);
  }

  @Delete("admin/catalog/brands/:id")
  @Roles("super_admin")
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteBrand(@Param("id") id: string) {
    await this.compat.deleteBrand(id);
  }

  @Get("admin/catalog/categories")
  @Roles("super_admin", "country_manager", "store_manager", "store_staff")
  listCategories() {
    return this.compat.listCategories();
  }

  @Post("admin/catalog/categories")
  @Roles("super_admin", "country_manager", "store_manager")
  @HttpCode(HttpStatus.CREATED)
  createCategory(@Body() dto: Record<string, unknown>) {
    return this.compat.createCategory(dto);
  }

  @Patch("admin/catalog/categories/:id")
  @Roles("super_admin", "country_manager", "store_manager")
  updateCategory(
    @Param("id") id: string,
    @Body() dto: Record<string, unknown>,
  ) {
    return this.compat.updateCategory(id, dto);
  }

  @Delete("admin/catalog/categories/:id")
  @Roles("super_admin")
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteCategory(@Param("id") id: string) {
    await this.compat.deleteCategory(id);
  }
}

/** Admin inventory compatibility controller — v1 URL shapes. */
@ApiTags("Admin — Inventory")
@ApiBearerAuth("access-token")
@Controller("admin/inventory")
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class AdminInventoryCompatController {
  constructor(
    private readonly compat: CatalogCompatService,
    private readonly analyticsService: AnalyticsService,
  ) {}

  @Patch("stock")
  @Roles("super_admin", "country_manager", "store_manager")
  @ApiOperation({
    summary: "Set a product's absolute stock across its variants",
  })
  async setStock(
    @Body() dto: { productId: string; stock: number },
    @CurrentUser() ctx: ScopeContext,
  ) {
    await this.compat.setStock(dto.productId, dto.stock, ctx);
    return { productId: dto.productId, stock: dto.stock };
  }

  @Get("low-stock")
  @Roles("super_admin", "country_manager", "store_manager", "finance")
  @ApiOperation({ summary: "List low-stock variants" })
  lowStock(@CurrentUser() ctx: ScopeContext) {
    return this.analyticsService.getLowStockProducts(ctx);
  }
}