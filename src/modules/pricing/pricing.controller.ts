import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  HttpCode,
  HttpStatus,
  MethodNotAllowedException,
  UseGuards,
} from "@nestjs/common";
import { PricingService } from "./pricing.service";
import { CreatePriceDto } from "./dto/create-price.dto";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { RolesGuard } from "../auth/guards/roles.guard";

@Controller("stores/:storeId/prices")
@UseGuards(RolesGuard)
export class PricingController {
  constructor(private readonly pricingService: PricingService) {}

  /**
   * POST /api/v1/stores/:storeId/prices
   * Create a new price record for a variant in this store.
   * Requires store_manager or finance role.
   */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles("store_manager", "finance")
  async createPrice(
    @Param("storeId") storeId: string,
    @Body() dto: CreatePriceDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    // Allow storeId from route param to override/populate dto
    dto.storeId = storeId;
    return this.pricingService.createPrice(dto, ctx);
  }

  /**
   * GET /api/v1/stores/:storeId/prices?variantId=<id>
   * List price history for a variant in this store.
   */
  @Get()
  @Roles("store_manager", "finance", "super_admin", "country_manager")
  listPriceHistory(
    @Param("storeId") storeId: string,
    @Query("variantId") variantId: string,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.pricingService.listPriceHistory(storeId, variantId, ctx);
  }

  /**
   * PATCH /api/v1/stores/:storeId/prices/:id → HTTP 405
   * StockItemPrice documents are immutable (append-only ledger).
   */
  @Patch(":id")
  updatePrice(): never {
    throw new MethodNotAllowedException(
      "StockItemPrice records are immutable; create a new price record instead",
    );
  }

  /**
   * DELETE /api/v1/stores/:storeId/prices/:id → HTTP 405
   * StockItemPrice documents are immutable (append-only ledger).
   */
  @Delete(":id")
  deletePrice(): never {
    throw new MethodNotAllowedException(
      "StockItemPrice records cannot be deleted",
    );
  }
}
