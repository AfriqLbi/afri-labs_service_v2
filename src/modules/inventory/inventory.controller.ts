import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  MethodNotAllowedException,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import { InventoryService } from "./inventory.service";
import { ReceiveStockDto } from "./dto/receive-stock.dto";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { RolesGuard } from "../auth/guards/roles.guard";

/**
 * InventoryController — stock ledger write surface.
 *
 * Task 17.2 exposes the receive-stock endpoint plus explicit HTTP 405
 * handlers for the append-only StockMovement collection (Requirement 19.3 /
 * Property 23). Reservation endpoints (Tasks 18.x) will be added later.
 */
@Controller("stores/:storeId/stock-movements")
@UseGuards(RolesGuard)
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  /**
   * POST /api/v1/stores/:storeId/stock-movements
   * Record an inbound receipt: append StockMovement(type='receive') and
   * increment StockLevel.onHand in one transaction (Requirement 19.2).
   */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles("store_manager", "country_manager", "super_admin")
  async receiveStock(
    @Param("storeId") storeId: string,
    @Body() dto: ReceiveStockDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    // Route param is authoritative for the scoped resource
    dto.storeId = storeId;
    return this.inventoryService.receiveStock(dto, ctx);
  }

  /**
   * PATCH /api/v1/stores/:storeId/stock-movements/:id → HTTP 405
   * StockMovement documents are immutable (append-only ledger).
   */
  @Patch(":id")
  updateStockMovement(): never {
    throw new MethodNotAllowedException(
      "StockMovement records are immutable; append a corrective movement instead",
    );
  }

  /**
   * DELETE /api/v1/stores/:storeId/stock-movements/:id → HTTP 405
   * StockMovement documents are immutable (append-only ledger).
   */
  @Delete(":id")
  deleteStockMovement(): never {
    throw new MethodNotAllowedException(
      "StockMovement records cannot be deleted",
    );
  }
}
