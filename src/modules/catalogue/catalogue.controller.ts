import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  MethodNotAllowedException,
  Res,
} from "@nestjs/common";
import { Response } from "express";
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiQuery,
} from "@nestjs/swagger";
import { CatalogueService } from "./catalogue.service";
import type { VariantWithPriceAndStock } from "./catalogue.service";
import { CreateMasterProductDto } from "./dto/create-master-product.dto";
import { UpdateMasterProductDto } from "./dto/update-master-product.dto";
import { CreateStoreProductDto } from "./dto/create-store-product.dto";
import { UpdateStoreProductDto } from "./dto/update-store-product.dto";
import { CreateVariantDto } from "./dto/create-variant.dto";
import { UpdateVariantDto } from "./dto/update-variant.dto";
import { CopyToStoreDto } from "./dto/copy-to-store.dto";
import { ListProductsQueryDto } from "./dto/list-products-query.dto";
import { ListMasterProductsQueryDto } from "./dto/list-master-products-query.dto";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Public } from "../../shared/decorators/public.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";

@ApiTags("Catalogue")
@Controller()
export class CatalogueController {
  constructor(private readonly service: CatalogueService) {}

  // ─── MasterProduct ──────────────────────────────────────────────────────────

  @Post("master-products")
  @Roles("super_admin")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Create a master product template" })
  @ApiCreatedResponse({ description: "MasterProduct created" })
  createMasterProduct(
    @Body() dto: CreateMasterProductDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.createMasterProduct(dto, ctx);
  }

  /**
   * GET /api/v1/master-products
   * Paginated master product listing for the admin master-product picker.
   * Each item carries the master doc plus per-store usage derived from the
   * storeproducts collection (storeProductCount + storeIds).
   */
  @Get("master-products")
  @Roles("super_admin", "country_manager", "store_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({
    summary: "List master products (with store usage counts)",
  })
  @ApiOkResponse({ description: "Paginated master product list" })
  @ApiQuery({
    name: "q",
    required: false,
    description: "Case-insensitive search on name and description",
  })
  @ApiQuery({
    name: "category",
    required: false,
    description:
      "Filter by category (matches categories[] or legacy category string)",
  })
  @ApiQuery({
    name: "gender",
    required: false,
    description: "Filter by gender (men|women|unisex)",
  })
  @ApiQuery({
    name: "limit",
    required: false,
    type: Number,
    description: "Max results (1–1000, default 20)",
  })
  @ApiQuery({
    name: "skip",
    required: false,
    type: Number,
    description: "Offset for pagination (default 0)",
  })
  listMasterProducts(
    @Query() query: ListMasterProductsQueryDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.listMasterProducts(query, ctx);
  }

  @Get("master-products/:id")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Get a master product by ID" })
  getMasterProduct(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.service.getMasterProduct(id, ctx);
  }

  @Patch("master-products/:id")
  @Roles("super_admin")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Update a master product" })
  updateMasterProduct(
    @Param("id") id: string,
    @Body() dto: UpdateMasterProductDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.updateMasterProduct(id, dto, ctx);
  }

  @Delete("master-products/:id")
  @ApiOperation({ summary: "Not allowed — master products cannot be deleted" })
  deleteMasterProduct(): never {
    throw new MethodNotAllowedException("MasterProducts cannot be deleted");
  }

  @Post("master-products/:id/copy-to-store")
  @Roles("super_admin", "store_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Copy a master product to a store" })
  copyToStore(
    @Param("id") masterProductId: string,
    @Body() dto: CopyToStoreDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.copyToStore(masterProductId, dto.targetStoreId, ctx);
  }

  // ─── StoreProduct ───────────────────────────────────────────────────────────

  @Post("products")
  @Roles("super_admin", "country_manager", "store_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Create a store product" })
  @ApiCreatedResponse({ description: "StoreProduct created" })
  createStoreProduct(
    @Body() dto: CreateStoreProductDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.createStoreProduct(dto, ctx);
  }

  @Get("products/:id")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Get a store product by ID" })
  getStoreProduct(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.service.getStoreProduct(id, ctx);
  }

  /**
   * GET /api/v1/stores/:storeId/products
   * Public product listing with optional search and filters.
   */
  @Public()
  @Get("stores/:storeId/products")
  @ApiOperation({
    summary: "List store products (public, with search & filters)",
  })
  @ApiOkResponse({ description: "Paginated product list" })
  @ApiQuery({
    name: "q",
    required: false,
    description: "Text search on name and description",
  })
  @ApiQuery({
    name: "isActive",
    required: false,
    type: Boolean,
    description: "Filter by active status (default true)",
  })
  @ApiQuery({
    name: "category",
    required: false,
    description: "Filter by category (from linked MasterProduct)",
  })
  @ApiQuery({
    name: "gender",
    required: false,
    description: "Filter by gender (men|women|unisex)",
  })
  @ApiQuery({
    name: "masterProductId",
    required: false,
    description: "Filter by linked master product id",
  })
  @ApiQuery({
    name: "limit",
    required: false,
    type: Number,
    description: "Max results (1–100, default 20)",
  })
  @ApiQuery({
    name: "skip",
    required: false,
    type: Number,
    description: "Offset for pagination (default 0)",
  })
  listProducts(
    @Param("storeId") storeId: string,
    @Query() query: ListProductsQueryDto,
  ) {
    return this.service.listProducts(storeId, query);
  }

  /**
   * GET /api/v1/stores/:storeId/products/:productId/variants
   * Returns all active variants for a product with price and stock — the
   * main endpoint for the storefront size/colour selector.
   */
  @Public()
  @Get("stores/:storeId/products/:productId/variants")
  @ApiOperation({ summary: "List variants with price and stock (public)" })
  @ApiOkResponse({
    description: "Active variants enriched with price and available stock",
  })
  listProductVariants(
    @Param("storeId") storeId: string,
    @Param("productId") productId: string,
  ): Promise<VariantWithPriceAndStock[]> {
    return this.service.getProductVariants(storeId, productId);
  }

  /** Phase 4: cache-aside slug read with X-Cache HIT/MISS header. */
  @Get("stores/:storeId/products/slug/:slug")
  @Public()
  @ApiOperation({ summary: "Get store product by slug (cache-aside)" })
  async getProductBySlug(
    @Param("storeId") storeId: string,
    @Param("slug") slug: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.service.getProductBySlug(storeId, slug);
    res.setHeader("X-Cache", result.cache);
    return result.data;
  }

  /**
   * GET /api/v1/stores/:storeId/products/:productId
   * Public single-product lookup by store + product ID.
   * Returns the same enriched shape as the product listing.
   * NOTE: declared after the slug route so the slug route takes priority.
   */
  @Public()
  @Get("stores/:storeId/products/:productId")
  @ApiOperation({ summary: "Get a store product by ID (public)" })
  @ApiOkResponse({ description: "Enriched product" })
  getStoreProductById(
    @Param("storeId") storeId: string,
    @Param("productId") productId: string,
  ) {
    return this.service.getStoreProductById(storeId, productId);
  }

  @Patch("products/:id")
  @Roles("super_admin", "country_manager", "store_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Update a store product" })
  updateStoreProduct(
    @Param("id") id: string,
    @Body() dto: UpdateStoreProductDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.updateStoreProduct(id, dto, ctx);
  }

  @Delete("products/:id")
  @ApiOperation({ summary: "Not allowed — store products cannot be deleted" })
  deleteStoreProduct(): never {
    throw new MethodNotAllowedException("StoreProducts cannot be deleted");
  }

  // ─── Variant ────────────────────────────────────────────────────────────────

  @Post("variants")
  @Roles("super_admin", "country_manager", "store_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Create a product variant" })
  @ApiCreatedResponse({ description: "Variant created" })
  createVariant(
    @Body() dto: CreateVariantDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.createVariant(dto, ctx);
  }

  @Get("variants/:id")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Get a variant by ID" })
  getVariant(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.service.getVariant(id, ctx);
  }

  @Patch("variants/:id")
  @Roles("super_admin", "country_manager", "store_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Update a variant" })
  updateVariant(
    @Param("id") id: string,
    @Body() dto: UpdateVariantDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.updateVariant(id, dto, ctx);
  }

  @Delete("variants/:id")
  @ApiOperation({ summary: "Not allowed — variants cannot be deleted" })
  deleteVariant(): never {
    throw new MethodNotAllowedException("Variants cannot be deleted");
  }

  /**
   * PATCH /api/v1/variants/:id/stock-settings
   * Update preorder flag and lead days on the StockLevel for a variant.
   * Also allows adjusting the lowStockThreshold alert.
   */
  @Patch("variants/:id/stock-settings")
  @Roles("super_admin", "country_manager", "store_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Update stock/preorder settings for a variant" })
  updateStockSettings(
    @Param("id") id: string,
    @Body()
    dto: {
      storeId: string;
      preorderEnabled?: boolean;
      preorderLeadDays?: number | null;
      lowStockThreshold?: number | null;
    },
    @CurrentUser() ctx: ScopeContext,
  ) {
    void ctx;
    return this.service.updateVariantStockSettings(id, dto.storeId, {
      preorderEnabled: dto.preorderEnabled,
      preorderLeadDays: dto.preorderLeadDays,
      lowStockThreshold: dto.lowStockThreshold,
    });
  }
}
