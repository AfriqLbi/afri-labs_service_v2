import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  MethodNotAllowedException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";

import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { RolesGuard } from "../auth/guards/roles.guard";
import { ScopeGuard } from "../../core/scope/scope.guard";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext, UserRole } from "../../shared/types/scope-context.types";
import { ErrorCode } from "../../shared/types/error-codes";
import { ProductionService } from "./production.service";
import { UpdateProductionJobDto } from "./dto/update-production-job.dto";
import { RecordQcDto } from "./dto/record-qc.dto";

/** Every staff role at or above `store_staff` (design.md route table). */
const STAFF_ROLES: UserRole[] = [
  "super_admin",
  "country_manager",
  "store_manager",
  "store_staff",
  "tailor",
  "finance",
];

/** Roles permitted to update stages / act as tailor (store_manager+ and tailor). */
const STAGE_UPDATE_ROLES: UserRole[] = [
  "super_admin",
  "country_manager",
  "store_manager",
  "tailor",
];

/** Roles permitted to record QC outcomes and cancel jobs. */
const MANAGER_ROLES: UserRole[] = [
  "super_admin",
  "country_manager",
  "store_manager",
];

/**
 * ProductionController
 *
 * Route table (design.md § ProductionModule):
 *
 * | Method | Path                         | Role                    |
 * |--------|------------------------------|-------------------------|
 * | GET    | /production-jobs             | store_staff+             |
 * | GET    | /production-jobs/:id         | store_staff+             |
 * | PATCH  | /production-jobs/:id         | tailor / store_manager+  |
 * | POST   | /production-jobs/:id/qc      | store_manager+           |
 * | PATCH  | /production-jobs/:id/cancel  | store_manager+           |
 * | DELETE | /production-jobs/:id         | HTTP 405 (always)        |
 *
 * Guard wiring: the controller applies the standard
 * JwtAuthGuard → ScopeGuard → RolesGuard chain itself (same convention as
 * CustomRequestsController and OrdersController).
 *
 * Requirements: 5.1, 5.4, 5.5, 5.6, 5.7
 */
@Controller("production-jobs")
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class ProductionController {
  constructor(private readonly productionService: ProductionService) {}

  /**
   * GET /api/v1/production-jobs?storeId=&countryId=&status=
   *
   * Scope-filtered listing for staff (Requirement 5.1).
   */
  @Roles(...STAFF_ROLES)
  @Get()
  listJobs(
    @CurrentUser() ctx: ScopeContext,
    @Query("storeId") storeId?: string,
    @Query("countryId") countryId?: string,
    @Query("status") status?: string,
  ) {
    return this.productionService.findAll(ctx, { storeId, countryId, status });
  }

  /**
   * GET /api/v1/production-jobs/:id — single job (Requirement 5.1).
   *
   * Staff may read only jobs within their store scope; super_admin reads any.
   */
  @Roles(...STAFF_ROLES)
  @Get(":id")
  async getJob(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    const job = await this.productionService.findById(id);

    if (!ctx.roles.includes("super_admin")) {
      const jobStoreId = String(job.storeId);
      if (!ctx.storeIds.includes(jobStoreId)) {
        throw new ForbiddenException({
          code: ErrorCode.SCOPE_VIOLATION,
          message: `ProductionJob belongs to store ${jobStoreId}, which is outside your scope`,
        });
      }
    }

    return job;
  }

  /**
   * PATCH /api/v1/production-jobs/:id — stage updates and tailor assignment
   * (Requirement 5.4). Stage updates apply first; the reloaded job is
   * returned after any tailor assignment is persisted.
   */
  @Roles(...STAGE_UPDATE_ROLES)
  @Patch(":id")
  async updateJob(
    @Param("id") id: string,
    @Body() dto: UpdateProductionJobDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    if (dto.stages) {
      await this.productionService.updateStages(
        id,
        dto.stages.map((s) => ({
          stageIndex: s.stageIndex,
          status: s.status,
        })),
        ctx,
      );
    }

    if (dto.assignedTailorId) {
      await this.productionService.assignTailor(id, dto.assignedTailorId, ctx);
    }

    return this.productionService.findById(id);
  }

  /**
   * POST /api/v1/production-jobs/:id/qc — record a QC outcome
   * (Requirements 5.5, 5.6).
   */
  @Roles(...MANAGER_ROLES)
  @Post(":id/qc")
  recordQc(
    @Param("id") id: string,
    @Body() dto: RecordQcDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.productionService.recordQc(
      id,
      dto.qcStatus,
      dto.notes ?? null,
      ctx,
    );
  }

  /**
   * PATCH /api/v1/production-jobs/:id/cancel — cancel a job that has not
   * started production (Requirement 5.6 side-exit).
   */
  @Roles(...MANAGER_ROLES)
  @Patch(":id/cancel")
  cancelJob(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.productionService.cancelJob(id, ctx);
  }

  /**
   * DELETE /api/v1/production-jobs/:id — always HTTP 405 (Requirement 5.7).
   */
  @Delete(":id")
  deleteJob(): never {
    throw new MethodNotAllowedException("Production jobs cannot be deleted");
  }
}
