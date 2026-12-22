import {
  Body,
  Controller,
  Delete,
  Get,
  MethodNotAllowedException,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import { CurrentUser } from '../../core/scope/current-user.decorator';
import { Roles } from '../../shared/decorators/roles.decorator';
import { ScopeContext } from '../../shared/types/scope-context.types';
import { CreateSupplierDto } from './dto/create-supplier.dto';
import { UpdateSupplierDto } from './dto/update-supplier.dto';
import { SuppliersService } from './suppliers.service';

/**
 * SuppliersController
 *
 * Exposes the supplier directory API under `/api/v1/suppliers`.
 *
 * Route table (design.md § SuppliersModule API Routes):
 *
 * | Method | Path               | Role            | Description     |
 * |--------|--------------------|-----------------|-----------------|
 * | POST   | /suppliers         | super_admin     | Create supplier |
 * | GET    | /suppliers         | store_manager+  | List suppliers  |
 * | GET    | /suppliers/:id     | store_manager+  | Get supplier    |
 * | PATCH  | /suppliers/:id     | super_admin     | Update supplier |
 * | DELETE | /suppliers/:id     | —               | HTTP 405        |
 *
 * Requirements: 3.4
 */
@Controller('suppliers')
export class SuppliersController {
  constructor(private readonly suppliersService: SuppliersService) {}

  // ─── Create supplier ───────────────────────────────────────────────────────

  /**
   * POST /api/v1/suppliers
   *
   * Creates a new supplier. Requires `super_admin` role.
   *
   * Requirements: 3.1, 3.2, 3.4
   */
  @Post()
  @Roles('super_admin')
  create(
    @Body() dto: CreateSupplierDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.suppliersService.create(dto, ctx);
  }

  // ─── List suppliers ────────────────────────────────────────────────────────

  /**
   * GET /api/v1/suppliers
   *
   * Lists suppliers scoped to the caller's company. Requires `store_manager+`.
   *
   * Query params:
   *   - `companyId` (optional): explicit company filter
   *   - `status` (optional): filter by `active` | `inactive`
   *
   * Requirements: 3.1, 3.4
   */
  @Get()
  @Roles('store_manager', 'country_manager', 'super_admin')
  findAll(
    @Query('companyId') companyId: string | undefined,
    @Query('status') status: string | undefined,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.suppliersService.findAll({ companyId, status }, ctx);
  }

  // ─── Get supplier ──────────────────────────────────────────────────────────

  /**
   * GET /api/v1/suppliers/:id
   *
   * Returns a single supplier by id. Requires `store_manager+`.
   *
   * Requirements: 3.1, 3.4
   */
  @Get(':id')
  @Roles('store_manager', 'country_manager', 'super_admin')
  findOne(
    @Param('id') id: string,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.suppliersService.findOne(id, ctx);
  }

  // ─── Update supplier ───────────────────────────────────────────────────────

  /**
   * PATCH /api/v1/suppliers/:id
   *
   * Partially updates a supplier. Requires `super_admin`.
   *
   * Requirements: 3.3, 3.4
   */
  @Patch(':id')
  @Roles('super_admin')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateSupplierDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.suppliersService.update(id, dto, ctx);
  }

  // ─── Delete (HTTP 405) ─────────────────────────────────────────────────────

  /**
   * DELETE /api/v1/suppliers/:id
   *
   * Suppliers cannot be hard-deleted (design.md Requirement 3.4).
   * Always returns HTTP 405 Method Not Allowed.
   */
  @Delete(':id')
  delete(): never {
    throw new MethodNotAllowedException(
      'Suppliers cannot be deleted; set status to inactive instead',
    );
  }
}
