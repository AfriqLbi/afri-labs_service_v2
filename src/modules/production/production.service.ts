import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { InjectQueue } from "@nestjs/bullmq";
import { Model, Types } from "mongoose";
import { Queue } from "bullmq";

import {
  ProductionJob,
  ProductionJobDocument,
  ProductionJobStatus,
  QcStatus,
} from "./schemas/production-job.schema";
import { Order, OrderDocument } from "../orders/schemas/order.schema";
import {
  CustomRequest,
  CustomRequestDocument,
} from "../custom-requests/schemas/custom-request.schema";
import { OrderStateMachine } from "../orders/order-state-machine";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { ErrorCode } from "../../shared/types/error-codes";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CreateProductionJobDto } from "./dto/create-production-job.dto";
import { AuditService } from "../../core/audit/audit.service";

/** BullMQ job name consumed by CreateProductionJobProcessor (Task 8.3). */
export const CREATE_PRODUCTION_JOB_JOB_NAME = "create_production_job";

/**
 * Default production SLA applied when a job is created without an explicit
 * due date (e.g. the payment-confirmation processor path): two weeks from
 * job creation.
 */
const DEFAULT_DUE_DATE_DAYS = 14;

/** Roles that may perform manager-level actions such as cancellation. */
const MANAGER_ROLES: ReadonlySet<string> = new Set([
  "store_manager",
  "country_manager",
  "super_admin",
]);

/**
 * ProductionService
 *
 * Implements CRUD and state-transition logic for ProductionJob documents.
 *
 * Key responsibilities (Requirements 5.3–5.6; design.md § ProductionModule):
 *
 *   `createJob`     — Insert ProductionJob; transition Order confirmed →
 *                     in_production via OrderStateMachine; enqueue
 *                     `production_started` notification.
 *
 *   `updateStages`  — Replace stage statuses on the job. When all stages
 *                     have status = 'done', transition job to `qc_pending`.
 *
 *   `recordQc`      — Record a QC outcome. If passed → job `completed`,
 *                     Order `ready`. If failed → job back to `in_progress`,
 *                     increment reworkCount.
 *
 *   `cancelJob`     — Require store_manager+; only allowed from `created` or
 *                     `in_progress`.
 *
 *   `findById`      — Load a single job or throw NotFoundException.
 *   `findAll`       — Scope-filtered list.
 *
 * No DELETE endpoint is registered — HTTP 405 is enforced at the controller
 * layer (Requirement 5.7).
 */
@Injectable()
export class ProductionService {
  constructor(
    @InjectModel(ProductionJob.name)
    private readonly jobModel: Model<ProductionJobDocument>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(CustomRequest.name)
    private readonly customRequestModel: Model<CustomRequestDocument>,
    @InjectQueue(QUEUE_NAMES.NOTIFICATIONS)
    private readonly notificationsQueue: Queue,
    private readonly auditService: AuditService,
  ) {}

  // ─── Processor entry point ──────────────────────────────────────────────────

  /**
   * Create a ProductionJob from a confirmed Order (Task 8.3 / Requirements
   * 5.2, 5.3).
   *
   * Used by {@link CreateProductionJobProcessor} after payment confirmation
   * for an Order with `channel = 'custom_request'`. Derives storeId,
   * countryId, and a default due date from the Order itself, then delegates
   * to {@link ProductionService.createJob}.
   *
   * @param orderId          ObjectId string of the confirmed Order.
   * @param customRequestId  ObjectId string of the linked CustomRequest (nullable).
   * @returns                The persisted ProductionJob document.
   */
  async createFromOrder(
    orderId: string,
    customRequestId: string | null,
  ): Promise<ProductionJobDocument> {
    const order = await this.orderModel
      .findById(new Types.ObjectId(orderId))
      .exec();

    if (!order) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Order ${orderId} not found`,
      });
    }

    const dto: CreateProductionJobDto = {
      storeId: String(order.storeId),
      countryId: String(order.countryId),
      dueDate: new Date(
        Date.now() + DEFAULT_DUE_DATE_DAYS * 86_400_000,
      ).toISOString(),
      stages: [
        { name: "cutting", status: "pending" },
        { name: "sewing", status: "pending" },
        { name: "finishing", status: "pending" },
      ],
      materials: [],
    };

    return this.createJob(orderId, customRequestId, dto);
  }

  // ─── Create ────────────────────────────────────────────────────────────────

  /**
   * Create a new ProductionJob and kick off the production lifecycle
   * (Requirements 5.1, 5.2, 5.3).
   *
   * Steps:
   *   1. Load the Order; verify it exists.
   *   2. Validate the Order is in `confirmed` status (the only legal source
   *      state for the confirmed → in_production transition).
   *   3. Insert the ProductionJob document with `status = created`.
   *   4. Transition the Order: confirmed → in_production via OrderStateMachine.
   *   5. Enqueue a `production_started` notification job (fire-and-forget).
   *
   * @param orderId          ObjectId string of the linked Order.
   * @param customRequestId  ObjectId string of the linked CustomRequest (nullable).
   * @param dto              Payload carrying storeId, countryId, dueDate, etc.
   * @returns                The persisted ProductionJob document.
   */
  async createJob(
    orderId: string,
    customRequestId: string | null,
    dto: CreateProductionJobDto,
  ): Promise<ProductionJobDocument> {
    // ── Step 1: Load order ──────────────────────────────────────────────────
    const order = await this.orderModel
      .findById(new Types.ObjectId(orderId))
      .exec();

    if (!order) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Order ${orderId} not found`,
      });
    }

    // ── Step 2: Validate order status ───────────────────────────────────────
    // assertCanTransition throws HTTP 400 if the transition is illegal.
    OrderStateMachine.assertCanTransition(order.status, "in_production");

    // ── Step 3: Insert ProductionJob ────────────────────────────────────────
    const job = await this.jobModel.create({
      storeId: new Types.ObjectId(dto.storeId),
      countryId: new Types.ObjectId(dto.countryId),
      orderId: new Types.ObjectId(orderId),
      customRequestId: customRequestId
        ? new Types.ObjectId(customRequestId)
        : null,
      assignedTailorId: dto.assignedTailorId
        ? new Types.ObjectId(dto.assignedTailorId)
        : null,
      dueDate: new Date(dto.dueDate),
      stages: (dto.stages ?? []).map((s) => ({
        name: s.name,
        status: s.status ?? "pending",
        startedAt: null,
        completedAt: null,
      })),
      materials: (dto.materials ?? []).map((m) => ({
        name: m.name,
        qty: m.qty,
        unit: m.unit,
        notes: m.notes ?? null,
      })),
      status: "created" as ProductionJobStatus,
      qcStatus: "pending" as QcStatus,
      qcNotes: null,
      reworkCount: 0,
    });

    // ── Step 4: Transition Order confirmed → in_production ──────────────────
    // Apply with optimistic lock. We use $inc version to match the pattern
    // established by OrderStateService in order-state-machine.ts.
    await this.orderModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(orderId), version: order.version },
        {
          $set: { status: "in_production" },
          $inc: { version: 1 },
        },
        { new: true },
      )
      .exec();

    // ── Step 5: Enqueue production_started notification (Requirement 12.4) ──
    const jobId = String(job._id);
    await this.notificationsQueue
      .add(
        "production_started",
        {
          templateType: "production_started",
          orderId,
          jobId,
          storeId: dto.storeId,
          countryId: dto.countryId,
        },
        {
          jobId: `production_started:${jobId}`,
          removeOnComplete: true,
        },
      )
      .catch(() => {
        // Notification enqueue failures are intentionally swallowed:
        // the job was already persisted and the Order transitioned.
      });
    // ── Step 5b. Transition the linked CustomRequest to 'in_production' ────
    // design.md § CustomRequest State Machine: quote_accepted → in_production
    // fires exactly when the ProductionJob is created.
    if (customRequestId) {
      await this.customRequestModel
        .findOneAndUpdate(
          {
            _id: new Types.ObjectId(customRequestId),
            status: "quote_accepted",
          },
          { $set: { status: "in_production" } },
          { new: true },
        )
        .exec();
    }

    // ── Step 5c. Audit job `production_job_created` (Task 18.1) ────────────
    this.auditService.enqueue({
      entity: "ProductionJob",
      entityId: jobId,
      action: "production_job_created",
      actorId: "system",
      storeId: dto.storeId,
      countryId: dto.countryId,
      before: null,
      after: { orderId, customRequestId, status: "created" },
    });

    return job;
  }

  // ─── Update Stages ─────────────────────────────────────────────────────────

  /**
   * Update the stage statuses on a ProductionJob (Requirement 5.4).
   *
   * Accepts a partial array of `{ stageIndex, status, startedAt?, completedAt? }`
   * updates and applies them to the matching stage by array index.
   *
   * When ALL stages have `status = 'done'` after the update, the job
   * transitions to `qc_pending`.
   *
   * @param jobId   ObjectId string of the ProductionJob.
   * @param stages  Array of stage updates keyed by stage array index.
   * @param ctx     Caller's scope context (used for scope enforcement).
   * @returns       The updated ProductionJob document.
   */
  async updateStages(
    jobId: string,
    stages: Array<{
      stageIndex: number;
      status: "pending" | "in_progress" | "done";
      startedAt?: Date;
      completedAt?: Date;
    }>,
    ctx: ScopeContext,
  ): Promise<ProductionJobDocument> {
    const job = await this.findById(jobId);

    this.assertWriteAccess(job, ctx);

    // Apply stage updates by index
    for (const update of stages) {
      const stage = job.stages[update.stageIndex];
      if (!stage) {
        throw new UnprocessableEntityException({
          code: ErrorCode.VALIDATION_ERROR,
          message: `Stage index ${update.stageIndex} does not exist on job ${jobId}`,
        });
      }
      stage.status = update.status;
      if (update.startedAt !== undefined) {
        stage.startedAt = update.startedAt;
      }
      if (update.completedAt !== undefined) {
        stage.completedAt = update.completedAt;
      }
    }

    // Check whether all stages are done (Requirement 5.4)
    const allDone =
      job.stages.length > 0 && job.stages.every((s) => s.status === "done");

    const $set: Record<string, unknown> = {
      stages: job.stages,
    };

    if (allDone && job.status === "in_progress") {
      $set["status"] = "qc_pending" as ProductionJobStatus;
    } else if (allDone && job.status === "created") {
      // The first stage update may take the job from created to qc_pending
      // if all stages are immediately marked done.
      $set["status"] = "qc_pending" as ProductionJobStatus;
    }

    const updated = await this.jobModel
      .findByIdAndUpdate(new Types.ObjectId(jobId), { $set }, { new: true })
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `ProductionJob ${jobId} not found`,
      });
    }

    return updated;
  }

  // ─── Assign Tailor ─────────────────────────────────────────────────────────

  /**
   * Assign (or reassign) the tailor responsible for a ProductionJob.
   *
   * Access mirrors the stage-update policy: super_admin bypasses; every
   * other role must sit inside the job's store scope.
   *
   * @param jobId       ObjectId string of the ProductionJob.
   * @param tailorId    ObjectId string of the tailor User.
   * @param ctx         Caller's scope context.
   * @returns           The updated ProductionJob document.
   */
  async assignTailor(
    jobId: string,
    tailorId: string,
    ctx: ScopeContext,
  ): Promise<ProductionJobDocument> {
    const job = await this.findById(jobId);
    this.assertWriteAccess(job, ctx);

    const updated = await this.jobModel
      .findByIdAndUpdate(
        new Types.ObjectId(jobId),
        { $set: { assignedTailorId: new Types.ObjectId(tailorId) } },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `ProductionJob ${jobId} not found`,
      });
    }

    return updated;
  }

  // ─── Record QC ─────────────────────────────────────────────────────────────

  /**
   * Record a QC outcome on a ProductionJob (Requirements 5.5, 5.6).
   *
   * QC pass (`qcStatus = 'passed'`):
   *   - Transition job to `completed`.
   *   - Transition Order to `ready`.
   *
   * QC fail (`qcStatus = 'failed'`):
   *   - Transition job back to `in_progress`.
   *   - Increment `reworkCount`.
   *
   * @param jobId     ObjectId string of the ProductionJob.
   * @param qcStatus  'passed' or 'failed'.
   * @param notes     Optional QC notes.
   * @param ctx       Caller's scope context.
   * @returns         The updated ProductionJob document.
   */
  async recordQc(
    jobId: string,
    qcStatus: "passed" | "failed",
    notes: string | null,
    ctx: ScopeContext,
  ): Promise<ProductionJobDocument> {
    const job = await this.findById(jobId);

    this.assertWriteAccess(job, ctx);

    if (job.status !== "qc_pending") {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `Cannot record QC on a job in status '${job.status}'. Job must be in 'qc_pending' status.`,
      });
    }

    const $set: Record<string, unknown> = {
      qcStatus,
      qcNotes: notes,
    };

    if (qcStatus === "passed") {
      // Requirement 5.5: job → completed; Order → ready
      $set["status"] = "completed" as ProductionJobStatus;

      await this.transitionOrderToReady(String(job.orderId));
    } else {
      // Requirement 5.6: job → in_progress; reworkCount++
      $set["status"] = "in_progress" as ProductionJobStatus;
    }

    const $inc: Record<string, number> =
      qcStatus === "failed" ? { reworkCount: 1 } : {};

    const updated = await this.jobModel
      .findByIdAndUpdate(
        new Types.ObjectId(jobId),
        { $set, ...(Object.keys($inc).length > 0 ? { $inc } : {}) },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `ProductionJob ${jobId} not found`,
      });
    }

    return updated;
  }

  // ─── Cancel ────────────────────────────────────────────────────────────────

  /**
   * Cancel a ProductionJob (Requirements 5.6, design.md ProductionJob State Machine).
   *
   * Requires `store_manager+` role and job must be in `created` or
   * `in_progress` status.
   *
   * @param jobId  ObjectId string of the ProductionJob.
   * @param ctx    Caller's scope context.
   * @returns      The updated ProductionJob document with status = 'cancelled'.
   */
  async cancelJob(
    jobId: string,
    ctx: ScopeContext,
  ): Promise<ProductionJobDocument> {
    // Role enforcement: store_manager or higher only
    if (!ctx.roles.some((r) => MANAGER_ROLES.has(r))) {
      throw new ForbiddenException({
        code: ErrorCode.FORBIDDEN,
        message: "Only store_manager or higher can cancel a production job",
      });
    }

    const job = await this.findById(jobId);

    this.assertWriteAccess(job, ctx);

    if (job.status !== "created" && job.status !== "in_progress") {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `Cannot cancel a production job in status '${job.status}'. Only 'created' or 'in_progress' jobs may be cancelled.`,
      });
    }

    const updated = await this.jobModel
      .findByIdAndUpdate(
        new Types.ObjectId(jobId),
        { $set: { status: "cancelled" as ProductionJobStatus } },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `ProductionJob ${jobId} not found`,
      });
    }

    return updated;
  }

  // ─── Read ──────────────────────────────────────────────────────────────────

  /**
   * Load a single ProductionJob by its ObjectId string.
   * Throws NotFoundException when no document exists.
   */
  async findById(id: string): Promise<ProductionJobDocument> {
    const doc = await this.jobModel.findById(new Types.ObjectId(id)).exec();

    if (!doc) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `ProductionJob ${id} not found`,
      });
    }

    return doc;
  }

  /**
   * List ProductionJobs with scope-aware filtering.
   *
   * - super_admin: all jobs matching optional filters.
   * - staff (non-customer): jobs within their storeIds scope.
   *
   * @param ctx       Caller's scope context.
   * @param filter    Optional storeId / countryId / status filters.
   * @returns         Array of matching ProductionJob documents.
   */
  async findAll(
    ctx: ScopeContext,
    filter?: {
      storeId?: string;
      countryId?: string;
      status?: string;
    },
  ): Promise<ProductionJobDocument[]> {
    const query: Record<string, unknown> = {};

    if (filter?.storeId) {
      query["storeId"] = new Types.ObjectId(filter.storeId);
    }

    if (filter?.countryId) {
      query["countryId"] = new Types.ObjectId(filter.countryId);
    }

    if (filter?.status) {
      query["status"] = filter.status;
    }

    if (!ctx.roles.includes("super_admin")) {
      // All non-super_admin callers (including store_staff, tailor, etc.)
      // are scoped to their assigned stores.
      const storeObjectIds = ctx.storeIds.map((id) => new Types.ObjectId(id));

      if (filter?.storeId) {
        // If a specific storeId was requested, verify it's in scope.
        if (!ctx.storeIds.includes(filter.storeId)) {
          return [];
        }
        query["storeId"] = new Types.ObjectId(filter.storeId);
      } else {
        query["storeId"] = { $in: storeObjectIds };
      }
    }

    return this.jobModel.find(query).exec();
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /**
   * Transition the linked Order to `ready` after a QC pass (Requirement 5.5).
   *
   * Uses optimistic locking consistent with OrderStateService; loads the
   * order fresh to obtain the current version, asserts the transition is
   * legal via OrderStateMachine, then applies the update.
   */
  private async transitionOrderToReady(orderId: string): Promise<void> {
    const order = await this.orderModel
      .findById(new Types.ObjectId(orderId))
      .exec();

    if (!order) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Order ${orderId} not found when recording QC pass`,
      });
    }

    OrderStateMachine.assertCanTransition(order.status, "ready");

    await this.orderModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(orderId), version: order.version },
        { $set: { status: "ready" }, $inc: { version: 1 } },
        { new: true },
      )
      .exec();
  }

  /**
   * Enforce write access: super_admin may access any job; all other roles
   * are limited to jobs within their storeIds scope.
   */
  private assertWriteAccess(
    job: ProductionJobDocument,
    ctx: ScopeContext,
  ): void {
    if (ctx.roles.includes("super_admin")) return;

    const jobStoreId = String(job.storeId);
    if (!ctx.storeIds.includes(jobStoreId)) {
      throw new ForbiddenException({
        code: ErrorCode.SCOPE_VIOLATION,
        message: `ProductionJob belongs to store ${jobStoreId}, which is outside your scope`,
      });
    }
  }
}
