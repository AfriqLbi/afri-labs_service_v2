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
  ReturnRequest,
  ReturnRequestDocument,
} from "./schemas/return-request.schema";
import { Order, OrderDocument } from "../orders/schemas/order.schema";
import {
  Country,
  CountryDocument,
} from "../organisation/schemas/country.schema";
import {
  StockLevel,
  StockLevelDocument,
} from "../inventory/schemas/stock-level.schema";
import {
  StockMovement,
  StockMovementDocument,
} from "../inventory/schemas/stock-movement.schema";
import { Payment, PaymentDocument } from "../payments/schemas/payment.schema";
import { User, UserDocument } from "../auth/schemas/user.schema";
import { PaymentsService } from "../payments/payments.service";
import { AuditService } from "../../core/audit/audit.service";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { ErrorCode } from "../../shared/types/error-codes";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CreateReturnDto } from "./dto/create-return.dto";
import { InspectReturnDto } from "./dto/inspect-return.dto";
import { ResolveReturnDto } from "./dto/resolve-return.dto";
import {
  SEND_EMAIL_JOB_NAME,
  SendEmailJobData,
} from "../notifications/notifications.service";

/** Milliseconds per day — used for the per-country return window. */
const MS_PER_DAY = 86_400_000;

/** Ledger references written on resolution stock movements. */
export const RETURN_MOVEMENT_REFERENCE = "return_resolution";
export const DAMAGE_MOVEMENT_REFERENCE = "damage_quarantine";

/** Notification job names for the returns lifecycle (Req 12.7, 12.8). */
export const RETURN_REQUESTED_JOB_NAME = "return_requested";
export const RETURN_RESOLVED_JOB_NAME = "return_resolved";

/** Roles permitted to approve and resolve returns. */
const MANAGER_ROLES: ReadonlySet<string> = new Set([
  "store_manager",
  "country_manager",
  "super_admin",
]);

/** Roles permitted to receive / inspect returns (store_staff and above). */
const STAFF_ROLES: ReadonlySet<string> = new Set([
  "store_staff",
  "store_manager",
  "country_manager",
  "super_admin",
  "tailor",
  "finance",
]);

/**
 * ReturnsService — return and exchange lifecycle (Tasks 13.2–13.4).
 *
 * Eligibility (Requirement 9.2):
 *   - parent Order status must be `delivered` or `completed`
 *     (else HTTP 422 ORDER_NOT_RETURNABLE)
 *   - the per-country return window, anchored on the Order's `deliveredAt`
 *     timestamp and sized by `Country.returnWindowDays`, must not have
 *     elapsed (else HTTP 422 RETURN_WINDOW_EXPIRED)
 *   - the Country's `featureFlags.returnsEnabled` must be true
 *     (else HTTP 422 FEATURE_DISABLED)
 *
 * Lifecycle (Requirements 9.3, 9.4):
 *   requested → approved (store_manager+, `return_requested` notification)
 *   approved → item_received
 *   item_received → inspected (per-line `conditionOnReceipt` required)
 *
 * Resolution (Requirements 9.5–9.7, Property 10):
 *   - status → resolved, resolvedAs / resolvedAt stamped
 *   - per line, inside ONE MongoDB transaction:
 *       resaleable → `return` StockMovement + StockLevel.onHand $inc qty
 *       damaged    → `damage` StockMovement, onHand unchanged (quarantine)
 *   - resolvedAs = refund → PaymentsService.refund() for the returned lines'
 *     snapshot value
 *   - `return_resolved` notification enqueued
 */
@Injectable()
export class ReturnsService {
  constructor(
    @InjectModel(ReturnRequest.name)
    private readonly returnModel: Model<ReturnRequestDocument>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Country.name)
    private readonly countryModel: Model<CountryDocument>,
    @InjectModel(StockLevel.name)
    private readonly stockLevelModel: Model<StockLevelDocument>,
    @InjectModel(StockMovement.name)
    private readonly stockMovementModel: Model<StockMovementDocument>,
    @InjectModel(Payment.name)
    private readonly paymentModel: Model<PaymentDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly paymentsService: PaymentsService,
    private readonly auditService: AuditService,
    @InjectQueue(QUEUE_NAMES.NOTIFICATIONS)
    private readonly notificationsQueue: Queue,
  ) {}

  // ─── Eligibility (Task 13.2 / Requirement 9.2) ─────────────────────────────

  /**
   * Validate that the Order identified by `orderId` may still be returned.
   *
   * @throws UnprocessableEntityException ORDER_NOT_RETURNABLE /
   *         RETURN_WINDOW_EXPIRED / FEATURE_DISABLED per Requirement 9.2.
   */
  async validateEligibility(orderId: string): Promise<OrderDocument> {
    const order = await this.orderModel
      .findById(new Types.ObjectId(orderId))
      .exec();

    if (!order) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Order ${orderId} not found`,
      });
    }

    if (order.status !== "delivered" && order.status !== "completed") {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_NOT_RETURNABLE,
        message: `Order ${orderId} is in status '${order.status}'; only delivered or completed orders can be returned`,
      });
    }

    const country = await this.countryModel
      .findById(order.countryId)
      .exec();

    if (!country) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Country ${String(order.countryId)} not found`,
      });
    }

    const anchor =
      order.deliveredAt instanceof Date ? order.deliveredAt : order.updatedAt;
    const windowEnd = new Date(
      anchor.getTime() + country.returnWindowDays * MS_PER_DAY,
    );

    if (Date.now() > windowEnd.getTime()) {
      throw new UnprocessableEntityException({
        code: ErrorCode.RETURN_WINDOW_EXPIRED,
        message: `The return window for order ${orderId} closed at ${windowEnd.toISOString()}`,
      });
    }

    if (country.featureFlags?.returnsEnabled === false) {
      throw new UnprocessableEntityException({
        code: ErrorCode.FEATURE_DISABLED,
        message: `Returns are disabled for country ${String(order.countryId)}`,
      });
    }

    return order;
  }

  // ─── Create (Task 13.3 / Requirements 9.1, 9.2) ─────────────────────────────

  /**
   * Submit a return request after validating eligibility.
   *
   * storeId / countryId / customerId are derived from the parent Order so a
   * caller cannot misattribute the claim. An audit job
   * `return_request_submitted` is enqueued (Task 18.1).
   */
  async createReturn(
    dto: CreateReturnDto,
    ctx: ScopeContext | null,
  ): Promise<ReturnRequestDocument> {
    const order = await this.validateEligibility(dto.orderId);

    const doc = await this.returnModel.create({
      storeId: order.storeId,
      countryId: order.countryId,
      orderId: new Types.ObjectId(dto.orderId),
      customerId: order.customerId ?? null,
      lines: dto.lines.map((line) => ({
        orderLineVariantId: new Types.ObjectId(line.orderLineVariantId),
        qty: line.qty,
        reason: line.reason,
        conditionOnReceipt: null,
      })),
      requestedResolution: dto.requestedResolution,
      staffNotes: dto.staffNotes ?? null,
      status: "requested",
      resolvedAs: null,
      resolvedAt: null,
    });

    this.auditService.enqueue({
      entity: "ReturnRequest",
      entityId: String((doc as { _id: Types.ObjectId })._id),
      action: "return_request_submitted",
      actorId: ctx?.userId ?? String(order.customerId ?? "customer"),
      storeId: String(order.storeId),
      countryId: String(order.countryId),
      before: null,
      after: { status: "requested", orderId: dto.orderId },
    });

    return doc;
  }

  // ─── Lifecycle transitions (Requirements 9.3, 9.4) ─────────────────────────

  /**
   * Approve a return request (store_manager+). Enqueues the
   * `return_requested` confirmation notification (Requirement 12.7).
   */
  async approveReturn(
    id: string,
    ctx: ScopeContext,
  ): Promise<ReturnRequestDocument> {
    this.assertManager(ctx);
    const doc = await this.findById(id);
    this.assertWriteAccess(doc, ctx);
    this.assertStatusTransition(doc.status, "approved");

    const updated = await this.returnModel
      .findByIdAndUpdate(
        new Types.ObjectId(id),
        { $set: { status: "approved" } },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `ReturnRequest ${id} not found`,
      });
    }

    this.enqueueReturnNotification(
      RETURN_REQUESTED_JOB_NAME,
      updated,
      "We have received your return request and it has been approved.",
    ).catch(() => {
      // Notification enqueue failures never fail the approval.
    });

    return updated;
  }

  /**
   * Mark the returned items as physically received (store_staff+).
   */
  async receiveItems(
    id: string,
    ctx: ScopeContext,
  ): Promise<ReturnRequestDocument> {
    this.assertStaff(ctx);
    const doc = await this.findById(id);
    this.assertWriteAccess(doc, ctx);
    this.assertStatusTransition(doc.status, "item_received");

    const updated = await this.returnModel
      .findByIdAndUpdate(
        new Types.ObjectId(id),
        { $set: { status: "item_received" } },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `ReturnRequest ${id} not found`,
      });
    }

    return updated;
  }

  /**
   * Record the per-line inspection outcome (store_staff+).
   *
   * Every return line must receive a `conditionOnReceipt` value before the
   * request transitions to `inspected` (Requirement 9.4).
   */
  async inspectItems(
    id: string,
    dto: InspectReturnDto,
    ctx: ScopeContext,
  ): Promise<ReturnRequestDocument> {
    this.assertStaff(ctx);
    const doc = await this.findById(id);
    this.assertWriteAccess(doc, ctx);
    this.assertStatusTransition(doc.status, "inspected");

    const conditionsByVariant = new Map(
      dto.lines.map((line) => [line.orderLineVariantId, line.conditionOnReceipt]),
    );

    // Every existing return line must be covered by the inspection payload.
    for (const line of doc.lines) {
      const variantId = String(line.orderLineVariantId);
      if (!conditionsByVariant.has(variantId)) {
        throw new UnprocessableEntityException({
          code: ErrorCode.VALIDATION_ERROR,
          message: `Return line for variant ${variantId} has no conditionOnReceipt value recorded`,
        });
      }
    }

    const updated = await this.returnModel
      .findByIdAndUpdate(
        new Types.ObjectId(id),
        {
          $set: {
            status: "inspected",
            lines: doc.lines.map((line) => ({
              ...line,
              conditionOnReceipt:
                conditionsByVariant.get(String(line.orderLineVariantId)) ??
                line.conditionOnReceipt,
            })),
            ...(dto.staffNotes !== undefined
              ? { staffNotes: dto.staffNotes }
              : {}),
          },
        },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `ReturnRequest ${id} not found`,
      });
    }

    return updated;
  }

  // ─── Resolution (Task 13.4 / Requirements 9.5–9.7) ─────────────────────────

  /**
   * Resolve a return request.
   *
   * Stock mutations run inside ONE MongoDB transaction (Requirement 9.6):
   *   - resaleable lines: `return` StockMovement + StockLevel.onHand $inc qty
   *   - damaged lines: `damage` StockMovement, onHand unchanged (Req 9.7)
   *
   * When `resolvedAs = refund`, PaymentsService.refund() is called outside
   * the transaction for the returned lines' Order snapshot value
   * (Requirement 9.5). A `return_resolved` notification is enqueued
   * (Requirement 12.8).
   */
  async resolveReturn(
    id: string,
    dto: ResolveReturnDto,
    ctx: ScopeContext,
  ): Promise<ReturnRequestDocument> {
    this.assertManager(ctx);
    const doc = await this.findById(id);
    this.assertWriteAccess(doc, ctx);
    this.assertStatusTransition(doc.status, "resolved");

    const order = await this.orderModel.findById(doc.orderId).exec();
    if (!order) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Order ${String(doc.orderId)} not found`,
      });
    }

    // ── Stock mutation transaction (Requirements 9.6, 9.7 / Property 10) ──
    const session = await this.stockLevelModel.db.startSession();

    try {
      await session.withTransaction(async () => {
        for (const line of doc.lines) {
          if (line.conditionOnReceipt === "resaleable") {
            // Restock: append-only `return` movement + onHand increment,
            // both inside the transaction.
            await this.stockLevelModel.findOneAndUpdate(
              {
                storeId: doc.storeId,
                variantId: line.orderLineVariantId,
              },
              { $inc: { onHand: line.qty } },
              { new: true, upsert: true, session },
            );

            await this.stockMovementModel.create(
              [
                {
                  storeId: doc.storeId,
                  countryId: doc.countryId,
                  variantId: line.orderLineVariantId,
                  type: "return" as const,
                  qty: line.qty,
                  unitCost: null,
                  reference: RETURN_MOVEMENT_REFERENCE,
                  referenceId: String((doc as { _id: Types.ObjectId })._id),
                  notes: null,
                  createdAt: new Date(),
                },
              ],
              { session },
            );
          } else if (
            line.conditionOnReceipt === "damaged" ||
            line.conditionOnReceipt === "missing_parts"
          ) {
            // Quarantine: append-only `damage` movement; onHand is NOT
            // incremented (Requirement 9.7).
            await this.stockMovementModel.create(
              [
                {
                  storeId: doc.storeId,
                  countryId: doc.countryId,
                  variantId: line.orderLineVariantId,
                  type: "damage" as const,
                  qty: line.qty,
                  unitCost: null,
                  reference: DAMAGE_MOVEMENT_REFERENCE,
                  referenceId: String((doc as { _id: Types.ObjectId })._id),
                  notes: `condition_on_receipt=${String(line.conditionOnReceipt)}`,
                  createdAt: new Date(),
                },
              ],
              { session },
            );
          }
          // Lines still lacking a condition (null) cannot mutate stock; the
          // inspection step is what stamps them.
        }
      });
    } finally {
      await session.endSession();
    }

    const updated = await this.returnModel
      .findByIdAndUpdate(
        new Types.ObjectId(id),
        {
          $set: {
            status: "resolved",
            resolvedAs: dto.resolvedAs,
            resolvedAt: new Date(),
            ...(dto.staffNotes !== undefined
              ? { staffNotes: dto.staffNotes }
              : {}),
          },
        },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `ReturnRequest ${id} not found`,
      });
    }

    // ── Refund path (Requirement 9.5) ─────────────────────────────────────
    if (dto.resolvedAs === "refund") {
      await this.issueRefund(doc, order, ctx);
    }

    this.enqueueReturnNotification(
      RETURN_RESOLVED_JOB_NAME,
      updated,
      `Your return has been resolved as ${dto.resolvedAs}.`,
    ).catch(() => {
      // Notification enqueue failures never fail the resolution.
    });

    return updated;
  }

  // ─── Read ───────────────────────────────────────────────────────────────────

  /**
   * Load a single ReturnRequest; throws NotFoundException when missing.
   */
  async findById(id: string): Promise<ReturnRequestDocument> {
    const doc = await this.returnModel
      .findById(new Types.ObjectId(id))
      .exec();

    if (!doc) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `ReturnRequest ${id} not found`,
      });
    }

    return doc;
  }

  /**
   * Scope-filtered listing (Requirement 9.1).
   *
   * super_admin sees all; staff see returns inside their storeIds scope;
   * customer-role callers see only their own returns.
   */
  async findAll(
    ctx: ScopeContext,
    filter?: { storeId?: string; orderId?: string; status?: string },
  ): Promise<ReturnRequestDocument[]> {
    const query: Record<string, unknown> = {};

    if (filter?.storeId) {
      query["storeId"] = new Types.ObjectId(filter.storeId);
    }
    if (filter?.orderId) {
      query["orderId"] = new Types.ObjectId(filter.orderId);
    }
    if (filter?.status) {
      query["status"] = filter.status;
    }

    if (!ctx.roles.includes("super_admin")) {
      const isStaff = ctx.roles.some((r) => r !== "customer");
      if (isStaff) {
        query["storeId"] = filter?.storeId
          ? new Types.ObjectId(filter.storeId)
          : { $in: ctx.storeIds.map((id) => new Types.ObjectId(id)) };
      } else {
        query["customerId"] = new Types.ObjectId(ctx.userId);
      }
    }

    return this.returnModel.find(query).exec();
  }

  /**
   * Load a return after enforcing caller access: staff must be inside the
   * return's store scope; customer-role callers must own the return.
   */
  async findForCaller(
    id: string,
    ctx: ScopeContext,
  ): Promise<ReturnRequestDocument> {
    const doc = await this.findById(id);
    this.assertWriteAccess(doc, ctx);
    return doc;
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /**
   * Refund the returned lines' snapshot value via PaymentsService.refund()
   * (Requirement 9.5). The succeeded Payment for the Order supplies the
   * gateway reference; when no refundable Payment exists the resolution is
   * rejected with HTTP 422 so staff can re-check the order.
   */
  private async issueRefund(
    doc: ReturnRequestDocument,
    order: OrderDocument,
    ctx: ScopeContext,
  ): Promise<void> {
    const payment = await this.paymentModel
      .findOne({
        orderId: new Types.ObjectId(String(doc.orderId)),
        status: { $in: ["succeeded", "partially_refunded"] },
      })
      .sort({ createdAt: -1 })
      .exec();

    if (!payment) {
      throw new UnprocessableEntityException({
        code: ErrorCode.CONFLICT,
        message: `No refundable payment found for order ${String(doc.orderId)}`,
      });
    }

    // Refund total: returned quantity × the Order line's frozen unit price.
    const variantQtys = new Map<string, number>();
    for (const line of doc.lines) {
      const key = String(line.orderLineVariantId);
      variantQtys.set(key, (variantQtys.get(key) ?? 0) + line.qty);
    }

    let refundTotal = 0;
    for (const orderLine of order.lines) {
      const qty = variantQtys.get(String(orderLine.variantId));
      if (qty) {
        refundTotal += qty * orderLine.unitPrice;
      }
    }

    if (refundTotal <= 0) {
      throw new UnprocessableEntityException({
        code: ErrorCode.INVALID_AMOUNT,
        message: "Returned lines resolve to a zero refund total",
      });
    }

    await this.paymentsService.refund(
      {
        paymentId: String((payment as { _id: Types.ObjectId })._id),
        amountMinorUnits: refundTotal,
        reason: `return_resolution:${String((doc as { _id: Types.ObjectId })._id)}`,
      },
      ctx,
    );
  }

  /**
   * Enqueue a returns lifecycle notification to the Order's customer or
   * guest contact (Requirements 12.7, 12.8).
   */
  private async enqueueReturnNotification(
    templateType: string,
    doc: ReturnRequestDocument,
    summaryLine: string,
  ): Promise<void> {
    const order = await this.orderModel.findById(doc.orderId).exec();

    let recipientEmail: string | null = order?.guestEmail ?? null;
    if (!recipientEmail && order?.customerId) {
      const user = await this.userModel.findById(order.customerId).exec();
      recipientEmail = user?.email ?? null;
    }

    if (!recipientEmail) return;

    const payload: SendEmailJobData = {
      templateType,
      recipientEmail,
      data: {
        returnRequestId: String((doc as { _id: Types.ObjectId })._id),
        orderId: String(doc.orderId),
        requestedResolution: doc.requestedResolution,
        resolvedAs: doc.resolvedAs ?? null,
        summaryLine,
      },
      idempotencyKey: `${templateType}:${String((doc as { _id: Types.ObjectId })._id)}`,
      storeId: String(doc.storeId),
      countryId: String(doc.countryId),
    };

    await this.notificationsQueue.add(SEND_EMAIL_JOB_NAME, payload, {
      jobId: payload.idempotencyKey,
      removeOnComplete: true,
      removeOnFail: false,
      attempts: 3,
    });
  }

  /**
   * Linear lifecycle guard: requested → approved → item_received → inspected
   * → resolved, with `rejected` reachable from any pre-resolution status.
   */
  private assertStatusTransition(
    from: ReturnRequestDocument["status"],
    to: ReturnRequestDocument["status"],
  ): void {
    const allowed: Record<string, string[]> = {
      requested: ["approved", "rejected"],
      approved: ["item_received", "rejected"],
      item_received: ["inspected", "rejected"],
      inspected: ["resolved", "rejected"],
      resolved: [],
      rejected: [],
    };

    if (!(allowed[from] ?? []).includes(to)) {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `Cannot transition return request from '${from}' to '${to}'`,
      });
    }
  }

  private assertManager(ctx: ScopeContext): void {
    if (!ctx.roles.some((r) => MANAGER_ROLES.has(r))) {
      throw new ForbiddenException({
        code: ErrorCode.FORBIDDEN,
        message: "Only store_manager or higher can perform this returns action",
      });
    }
  }

  private assertStaff(ctx: ScopeContext): void {
    if (!ctx.roles.some((r) => STAFF_ROLES.has(r))) {
      throw new ForbiddenException({
        code: ErrorCode.FORBIDDEN,
        message: "Staff access is required for this returns action",
      });
    }
  }

  /**
   * Access predicate: super_admin bypasses; staff must be inside the
   * return's store scope; customer-role callers must own the return.
   */
  private assertWriteAccess(
    doc: ReturnRequestDocument,
    ctx: ScopeContext,
  ): void {
    if (ctx.roles.includes("super_admin")) return;

    const isStaff = ctx.roles.some((r) => r !== "customer");
    if (isStaff) {
      const docStoreId = String(doc.storeId);
      if (!ctx.storeIds.includes(docStoreId)) {
        throw new ForbiddenException({
          code: ErrorCode.SCOPE_VIOLATION,
          message: `ReturnRequest belongs to store ${docStoreId}, which is outside your scope`,
        });
      }
      return;
    }

    const docCustomerId = doc.customerId ? String(doc.customerId) : null;
    if (!docCustomerId || docCustomerId !== ctx.userId) {
      throw new ForbiddenException({
        code: ErrorCode.SCOPE_VIOLATION,
        message: "Customers may only access their own return requests",
      });
    }
  }
}
