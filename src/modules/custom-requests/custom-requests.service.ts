import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";

import {
  CustomRequest,
  CustomRequestDocument,
} from "./schemas/custom-request.schema";
import {
  Country,
  CountryDocument,
} from "../organisation/schemas/country.schema";
import { AuditService } from "../../core/audit/audit.service";
import { ErrorCode } from "../../shared/types/error-codes";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CreateCustomRequestDto } from "./dto/create-custom-request.dto";
import { UpdateCustomRequestDto } from "./dto/update-custom-request.dto";

/** Roles that may assign staff or perform manager-level mutations. */
const MANAGER_ROLES: ReadonlySet<string> = new Set([
  "store_manager",
  "country_manager",
  "super_admin",
]);

/**
 * CustomRequestsService
 *
 * Implements CRUD and state-transition logic for the CustomRequest lifecycle.
 *
 * Responsibilities (Requirements 3.3, 3.4, 4.6):
 *  - `submitRequest(dto)` — validate customRequestsEnabled feature flag, create
 *    document with status = 'submitted', enqueue audit job.
 *  - `findById(id)` — load single CustomRequest or throw 404.
 *  - `findAll(filter)` — scope-filtered list query.
 *  - `updateRequest(id, dto, ctx)` — apply partial updates; enforce price-lock
 *    and measurements-lock rules.
 *  - `assignStaff(id, staffId, ctx)` — require store_manager+; set
 *    assignedStaffId; transition status to under_review.
 *  - `lock(id)` — set priceLocked + measurementsLocked after payment
 *    confirmation (called by ProcessWebhookProcessor, Task 6.1).
 *  - `cancelRequest(id, ctx)` — staff cancellation before in_production.
 *
 * No DELETE endpoint is registered (HTTP 405 — Requirement 3.5).
 */
@Injectable()
export class CustomRequestsService {
  constructor(
    @InjectModel(CustomRequest.name)
    private readonly customRequestModel: Model<CustomRequestDocument>,
    @InjectModel(Country.name)
    private readonly countryModel: Model<CountryDocument>,
    private readonly auditService: AuditService,
  ) {}

  // ─── Create ────────────────────────────────────────────────────────────────

  /**
   * Submit a new custom request (Requirement 3.3).
   *
   * Steps:
   *   1. Validate that `featureFlags.customRequestsEnabled = true` for the
   *      target country; throw FEATURE_DISABLED if not.
   *   2. Insert the CustomRequest document with `status = submitted`.
   *   3. Enqueue an audit job `custom_request_submitted` (fire-and-forget).
   *
   * @param dto   Validated CreateCustomRequestDto.
   * @returns     The persisted CustomRequest document.
   */
  async submitRequest(
    dto: CreateCustomRequestDto,
  ): Promise<CustomRequestDocument> {
    // Step 1: Feature flag gate (Requirement 3.2)
    const country = await this.countryModel
      .findById(new Types.ObjectId(dto.countryId))
      .exec();

    if (!country) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Country ${dto.countryId} not found`,
      });
    }

    if (country.featureFlags?.customRequestsEnabled === false) {
      throw new UnprocessableEntityException({
        code: ErrorCode.FEATURE_DISABLED,
        message: "Custom requests are disabled for this country",
      });
    }

    // Step 2: Create the document
    const doc = await this.customRequestModel.create({
      storeId: new Types.ObjectId(dto.storeId),
      countryId: new Types.ObjectId(dto.countryId),
      customerId: dto.customerId ? new Types.ObjectId(dto.customerId) : null,
      guestEmail: dto.guestEmail ?? null,
      title: dto.title,
      description: dto.description,
      measurements: dto.measurements ?? {},
      referenceImageUrls: dto.referenceImageUrls ?? [],
      budget: dto.budget ?? null,
      currency: dto.currency,
      notes: dto.notes ?? null,
      status: "submitted",
    });

    // Step 3: Audit (fire-and-forget)
    this.auditService.enqueue({
      entity: "CustomRequest",
      entityId: String(doc._id),
      action: "custom_request_submitted",
      actorId: dto.customerId ?? dto.guestEmail ?? "guest",
      storeId: dto.storeId,
      countryId: dto.countryId,
      before: null,
      after: { status: "submitted" },
    });

    return doc;
  }

  // ─── Read ──────────────────────────────────────────────────────────────────

  /**
   * Load a single CustomRequest by its ObjectId string.
   * Throws NotFoundException when no document exists.
   */
  async findById(id: string): Promise<CustomRequestDocument> {
    const doc = await this.customRequestModel
      .findById(new Types.ObjectId(id))
      .exec();

    if (!doc) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `CustomRequest ${id} not found`,
      });
    }

    return doc;
  }

  /**
   * List CustomRequests with scope-aware filtering (Requirement 3.1).
   *
   * - super_admin: all requests matching the optional storeId/countryId filter.
   * - staff (non-customer): requests within their storeIds scope.
   * - Customers see their own requests when customerId is provided.
   *
   * @param ctx         Caller's scope context.
   * @param storeId     Optional storeId filter.
   * @param countryId   Optional countryId filter.
   * @param status      Optional status filter.
   */
  async findAll(
    ctx: ScopeContext,
    storeId?: string,
    countryId?: string,
    status?: string,
  ): Promise<CustomRequestDocument[]> {
    const filter: Record<string, unknown> = {};

    if (storeId) {
      filter["storeId"] = new Types.ObjectId(storeId);
    }

    if (countryId) {
      filter["countryId"] = new Types.ObjectId(countryId);
    }

    if (status) {
      filter["status"] = status;
    }

    if (ctx.roles.includes("super_admin")) {
      // No additional scoping for super_admin
    } else {
      const isStaff = ctx.roles.some((r) => r !== "customer");

      if (isStaff) {
        // Staff may only see requests in their assigned stores
        filter["storeId"] = {
          $in: ctx.storeIds.map((id) => new Types.ObjectId(id)),
        };
        // Override any external storeId filter to still respect scope
        if (storeId && !ctx.storeIds.includes(storeId)) {
          return [];
        }
        if (storeId) {
          filter["storeId"] = new Types.ObjectId(storeId);
        }
      } else {
        // Customer — only their own requests
        filter["customerId"] = new Types.ObjectId(ctx.userId);
      }
    }

    return this.customRequestModel.find(filter).exec();
  }

  // ─── Update ────────────────────────────────────────────────────────────────

  /**
   * Apply a partial update to a CustomRequest (Requirement 4.6).
   *
   * Enforces lock invariants before mutating:
   *  - If `priceLocked = true` and `dto.lines` is present → throw PRICE_LOCKED.
   *  - If `measurementsLocked = true` and `dto.measurements` is present → throw
   *    PRICE_LOCKED (same error code as spec).
   *
   * @param id    CustomRequest ObjectId string.
   * @param dto   Partial update payload.
   * @param ctx   Caller's scope context (used for scope enforcement).
   * @returns     The updated CustomRequest document.
   */
  async updateRequest(
    id: string,
    dto: UpdateCustomRequestDto,
    ctx: ScopeContext,
  ): Promise<CustomRequestDocument> {
    const doc = await this.findById(id);

    // Enforce store-scope access for non-super_admin callers
    this.assertWriteAccess(doc, ctx);

    // Enforce price lock (Requirement 4.6)
    if (doc.priceLocked && dto.lines !== undefined) {
      throw new UnprocessableEntityException({
        code: ErrorCode.PRICE_LOCKED,
        message:
          "Quote line prices cannot be modified after payment has been confirmed",
      });
    }

    // Enforce measurements lock (Requirement 4.6)
    if (doc.measurementsLocked && dto.measurements !== undefined) {
      throw new UnprocessableEntityException({
        code: ErrorCode.PRICE_LOCKED,
        message:
          "Measurements cannot be modified after payment has been confirmed",
      });
    }

    const $set: Record<string, unknown> = {};

    if (dto.title !== undefined) $set["title"] = dto.title;
    if (dto.description !== undefined) $set["description"] = dto.description;
    if (dto.notes !== undefined) $set["notes"] = dto.notes;
    if (dto.referenceImageUrls !== undefined) {
      $set["referenceImageUrls"] = dto.referenceImageUrls;
    }
    if (!doc.measurementsLocked && dto.measurements !== undefined) {
      $set["measurements"] = dto.measurements;
    }

    const updated = await this.customRequestModel
      .findByIdAndUpdate(new Types.ObjectId(id), { $set }, { new: true })
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `CustomRequest ${id} not found`,
      });
    }

    return updated;
  }

  // ─── Assign Staff ──────────────────────────────────────────────────────────

  /**
   * Assign a staff member and transition to `under_review` (Requirement 3.4).
   *
   * Requirements:
   *  - Caller must hold `store_manager` or higher role.
   *  - Sets `assignedStaffId` on the document.
   *  - Transitions status from `submitted` to `under_review`.
   *
   * @param id        CustomRequest ObjectId string.
   * @param staffId   ObjectId string of the staff User to assign.
   * @param ctx       Caller's scope context.
   * @returns         The updated CustomRequest document.
   */
  async assignStaff(
    id: string,
    staffId: string,
    ctx: ScopeContext,
  ): Promise<CustomRequestDocument> {
    // Role enforcement: store_manager or higher only (Requirement 3.4)
    if (!ctx.roles.some((r) => MANAGER_ROLES.has(r))) {
      throw new ForbiddenException({
        code: ErrorCode.FORBIDDEN,
        message:
          "Only store_manager or higher can assign staff to a custom request",
      });
    }

    const doc = await this.findById(id);

    // Enforce store-scope access
    this.assertWriteAccess(doc, ctx);

    const updated = await this.customRequestModel
      .findByIdAndUpdate(
        new Types.ObjectId(id),
        {
          $set: {
            assignedStaffId: new Types.ObjectId(staffId),
            // Transition to under_review when coming from submitted or
            // reverting from quote_sent back to under_review
            ...(doc.status === "submitted" || doc.status === "quote_sent"
              ? { status: "under_review" }
              : {}),
          },
        },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `CustomRequest ${id} not found`,
      });
    }

    return updated;
  }

  // ─── Lock (called post-payment) ────────────────────────────────────────────

  /**
   * Lock price and measurements after payment confirmation (Requirement 4.6).
   *
   * Called by `ProcessWebhookProcessor` after a successful payment for an
   * Order whose `channel = 'custom_request'` (Task 6.1).
   *
   * @param id  CustomRequest ObjectId string.
   */
  async lock(id: string): Promise<void> {
    await this.customRequestModel
      .findByIdAndUpdate(new Types.ObjectId(id), {
        $set: { priceLocked: true, measurementsLocked: true },
      })
      .exec();
  }

  // ─── Cancel ────────────────────────────────────────────────────────────────

  /**
   * Cancel a CustomRequest (staff only; before `in_production` status).
   *
   * Per design.md state machine:
   *   any → cancelled  (staff only, before in_production)
   *
   * @param id   CustomRequest ObjectId string.
   * @param ctx  Caller's scope context.
   */
  async cancelRequest(
    id: string,
    ctx: ScopeContext,
  ): Promise<CustomRequestDocument> {
    if (!ctx.roles.some((r) => MANAGER_ROLES.has(r))) {
      throw new ForbiddenException({
        code: ErrorCode.FORBIDDEN,
        message: "Only store_manager or higher can cancel a custom request",
      });
    }

    const doc = await this.findById(id);
    this.assertWriteAccess(doc, ctx);

    if (
      doc.status === "in_production" ||
      doc.status === "completed" ||
      doc.status === "cancelled"
    ) {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `Cannot cancel a custom request in status '${doc.status}'`,
      });
    }

    const updated = await this.customRequestModel
      .findByIdAndUpdate(
        new Types.ObjectId(id),
        { $set: { status: "cancelled" } },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `CustomRequest ${id} not found`,
      });
    }

    return updated;
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /**
   * Enforce write access: super_admin may access any request; staff are
   * limited to requests within their storeIds scope.
   */
  private assertWriteAccess(
    doc: CustomRequestDocument,
    ctx: ScopeContext,
  ): void {
    if (ctx.roles.includes("super_admin")) return;

    const isStaff = ctx.roles.some((r) => r !== "customer");
    if (isStaff) {
      const docStoreId = String(doc.storeId);
      if (!ctx.storeIds.includes(docStoreId)) {
        throw new ForbiddenException({
          code: ErrorCode.SCOPE_VIOLATION,
          message: `CustomRequest belongs to store ${docStoreId}, which is outside your scope`,
        });
      }
      return;
    }

    // Customer-role callers may only mutate their own requests
    const docCustomerId = doc.customerId ? String(doc.customerId) : null;
    if (!docCustomerId || docCustomerId !== ctx.userId) {
      throw new ForbiddenException({
        code: ErrorCode.SCOPE_VIOLATION,
        message: "Customers may only modify their own custom requests",
      });
    }
  }
}
