import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  MethodNotAllowedException,
  Res,
} from "@nestjs/common";
import { Response } from "express";
import { CatalogueService } from "./catalogue.service";
import { CreateMasterProductDto } from "./dto/create-master-product.dto";
import { UpdateMasterProductDto } from "./dto/update-master-product.dto";
import { CreateStoreProductDto } from "./dto/create-store-product.dto";
import { UpdateStoreProductDto } from "./dto/update-store-product.dto";
import { CreateVariantDto } from "./dto/create-variant.dto";
import { UpdateVariantDto } from "./dto/update-variant.dto";
import { CopyToStoreDto } from "./dto/copy-to-store.dto";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";

@Controller()
export class CatalogueController {
  constructor(private readonly service: CatalogueService) {}

  // ─── MasterProduct ──────────────────────────────────────────────────────────

  @Post("master-products")
  @Roles("super_admin")
  createMasterProduct(
    @Body() dto: CreateMasterProductDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.createMasterProduct(dto, ctx);
  }

  @Get("master-products/:id")
  getMasterProduct(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.service.getMasterProduct(id, ctx);
  }

  @Patch("master-products/:id")
  @Roles("super_admin")
  updateMasterProduct(
    @Param("id") id: string,
    @Body() dto: UpdateMasterProductDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.updateMasterProduct(id, dto, ctx);
  }

  @Delete("master-products/:id")
  deleteMasterProduct(): never {
    throw new MethodNotAllowedException("MasterProducts cannot be deleted");
  }

  @Post("master-products/:id/copy-to-store")
  @Roles("super_admin", "store_manager")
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
  createStoreProduct(
    @Body() dto: CreateStoreProductDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.createStoreProduct(dto, ctx);
  }

  @Get("products/:id")
  getStoreProduct(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.service.getStoreProduct(id, ctx);
  }

  /** Phase 4: cache-aside slug read with X-Cache HIT/MISS header. */
  @Get("stores/:storeId/products/slug/:slug")
  async getProductBySlug(
    @Param("storeId") storeId: string,
    @Param("slug") slug: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.service.getProductBySlug(storeId, slug);
    res.setHeader("X-Cache", result.cache);
    return result.data;
  }

  @Patch("products/:id")
  @Roles("super_admin", "country_manager", "store_manager")
  updateStoreProduct(
    @Param("id") id: string,
    @Body() dto: UpdateStoreProductDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.updateStoreProduct(id, dto, ctx);
  }

  @Delete("products/:id")
  deleteStoreProduct(): never {
    throw new MethodNotAllowedException("StoreProducts cannot be deleted");
  }

  // ─── Variant ────────────────────────────────────────────────────────────────

  @Post("variants")
  @Roles("super_admin", "country_manager", "store_manager")
  createVariant(
    @Body() dto: CreateVariantDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.createVariant(dto, ctx);
  }

  @Get("variants/:id")
  getVariant(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.service.getVariant(id, ctx);
  }

  @Patch("variants/:id")
  @Roles("super_admin", "country_manager", "store_manager")
  updateVariant(
    @Param("id") id: string,
    @Body() dto: UpdateVariantDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.updateVariant(id, dto, ctx);
  }

  @Delete("variants/:id")
  deleteVariant(): never {
    throw new MethodNotAllowedException("Variants cannot be deleted");
  }
}
