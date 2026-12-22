import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { InjectQueue } from "@nestjs/bullmq";
import { Model, Types } from "mongoose";
import { Queue } from "bullmq";

import { Order, OrderDocument } from "../orders/schemas/order.schema";
import { Counter, CounterDocument } from "../inventory/schemas/counter.schema";
import {
  StockLevel,
  StockLevelDocument,
} from "../inventory/schemas/stock-level.schema";
import {
  StockMovement,
  StockMovementDocument,
} from "../inventory/schemas/stock-movement.schema";
import { Store, StoreDocument } from "../organisation/schemas/store.schema";
import {
  Country,
  CountryDocument,
} from "../organisation/schemas/country.schema";
import { Variant, VariantDocument } from "../catalogue/schemas/variant.schema";
import {
  StoreProduct,
  StoreProductDocument,
} from "../catalogue/schemas/store-product.schema";
import { User, UserDocument } from "../auth/schemas/user.schema";
import { PriceResolutionService } from "../pricing/price-resolution.service";
import { OrderNumberService } from "../orders/order-number.service";
import { AuditService } from "../../core/audit/audit.service";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { ErrorCode } from "../../shared/types/error-codes";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CreatePosOrderDto } from "./dto/create-pos-order.dto";
import {
  SEND_EMAIL_JOB_NAME,
  SendEmailJobData,
} from "../notifications/notifications.service";

/** Ledger reference written on `sale` movements produced by POS commits. */
export const POS_SALE_MOVEMENT_REFERENCE = "pos_order";

/** Notification job name for the POS receipt email (Requirement 8.3). */
export const POS_ORDER_PLACED_JOB_NAME = "order_placed";

/**
 * PosService — walk-in point-of-sale order creation (Task 12.2).
 *
 * `createPosOrder()` implements the design.md § PosModule flow:
 *
 *   Pre-checks (HTTP 422 POS_UNAVAILABLE on failure — Requirement 8.1):
 *     - the target store exists and has `type = 'physical'`
 *     - the Country's `featureFlags.posEnabled = true`
 *     (the FeatureFlagGuard on the route additionally rejects with
 *     FEATURE_DISABLED before the handler runs)
 *
 *   Cash validation (Requirement 8.4):
 *     - `paidAmount >= total`, else HTTP 422 INSUFFICIENT_CASH
 *     - `changeGiven = paidAmount - total` exactly (Property 9)
 *
 *   Within ONE MongoDB session transaction (Requirement 8.3):
 *     1. prices are resolved per line via PriceResolutionService
 *        (resolution happens before the session; snapshot arithmetic only
 *        inside)
 *     2. the Order is created with `channel = 'pos'`, `status = 'confirmed'`,
 *        and a populated `posPayment` sub-document — no Reservation documents
 *        exist anywhere in the flow
 *     3. per line, StockLevel.onHand is decremented atomically under a
 *        `$expr` availability guard; a failed guard aborts the transaction
 *        with HTTP 409 INSUFFICIENT_STOCK
 *     4. one append-only `sale` StockMovement is written per line
 *
 *   Post-transaction (fire-and-forget):
 *     5. audit job `pos_order_created` (Requirement 8.5)
 *     6. `order_placed` notification to the staff member's email
 *
 * Requirements: 8.1–8.5; Properties 8 and 9.
 */
@Injectable()
export class PosService {
  constructor(
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Counter.name)
    private readonly counterModel: Model<CounterDocument>,
    @InjectModel(StockLevel.name)
    private readonly stockLevelModel: Model<StockLevelDocument>,
    @InjectModel(StockMovement.name)
    private readonly stockMovementModel: Model<StockMovementDocument>,
    @InjectModel(Store.name)
    private readonly storeModel: Model<StoreDocument>,
    @InjectModel(Country.name)
    private readonly countryModel: Model<CountryDocument>,
    @InjectModel(Variant.name)
    private readonly variantModel: Model<VariantDocument>,
    @InjectModel(StoreProduct.name)
    private readonly storeProductModel: Model<StoreProductDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly priceResolutionService: PriceResolutionService,
    private readonly orderNumberService: OrderNumberService,
    private readonly auditService: AuditService,
    @InjectQueue(QUEUE_NAMES.NOTIFICATIONS)
    private readonly notificationsQueue: Queue,
  ) {}

  // ─── Create POS order ──────────────────────────────────────────────────────

  /**
   * Create a walk-in POS order with immediate stock commit and payment record
   * (Requirements 8.1–8.5).
   *
   * @param dto  Validated CreatePosOrderDto.
   * @param ctx  Caller's scope context (staff member operating the till).
   * @returns   The persisted Order document (channel = 'pos', status = 'confirmed').
   */
  async createPosOrder(
    dto: CreatePosOrderDto,
    ctx: ScopeContext,
  ): Promise<OrderDocument> {
    const now = new Date();

    // ── Pre-check 1: store must exist and be physical (Requirement 8.1) ──
    const store = await this.storeModel
      .findById(new Types.ObjectId(dto.storeId))
      .exec();

    if (!store) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Store ${dto.storeId} not found`,
      });
    }

    if (store.type !== "physical") {
      throw new UnprocessableEntityException({
        code: ErrorCode.POS_UNAVAILABLE,
        message: `POS sales are unavailable in store ${dto.storeId} (store type '${store.type}')`,
      });
    }

    // ── Pre-check 2: Country posEnabled feature flag (Requirement 8.1) ────
    const country = await this.countryModel
      .findById(new Types.ObjectId(dto.countryId))
      .exec();

    if (!country) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Country ${dto.countryId} not found`,
      });
    }

    if (country.featureFlags?.posEnabled === false) {
      throw new UnprocessableEntityException({
        code: ErrorCode.POS_UNAVAILABLE,
        message: `POS sales are disabled for country ${dto.countryId}`,
      });
    }

    // ── Price resolution + snapshots (Requirement 8.3b) ────────────────────
    type ResolvedPosLine = {
      variantId: Types.ObjectId;
      storeProductId: Types.ObjectId;
      sku: string;
      name: string;
      attributes: Record<string, unknown>;
      unitPrice: number;
      currency: string;
      qty: number;
      lineTotal: number;
    };

    const resolvedLines: ResolvedPosLine[] = [];

    for (const line of dto.lines) {
      const resolved = await this.priceResolutionService.resolveWithCountry(
        dto.storeId,
        line.variantId,
        dto.countryId,
        now,
      );

      const variant = await this.variantModel
        .findById(new Types.ObjectId(line.variantId))
        .exec();
      if (!variant) {
        throw new NotFoundException({
          code: ErrorCode.NOT_FOUND,
          message: `Variant ${line.variantId} not found`,
        });
      }

      const storeProduct = await this.storeProductModel
        .findById(new Types.ObjectId(line.storeProductId))
        .exec();
      if (!storeProduct) {
        throw new NotFoundException({
          code: ErrorCode.NOT_FOUND,
          message: `StoreProduct ${line.storeProductId} not found`,
        });
      }

      const attributesObj: Record<string, unknown> = {};
      if (variant.attributes instanceof Map) {
        for (const [k, v] of variant.attributes.entries()) {
          attributesObj[k] = v;
        }
      } else if (variant.attributes && typeof variant.attributes === "object") {
        Object.assign(attributesObj, variant.attributes);
      }

      resolvedLines.push({
        variantId: new Types.ObjectId(line.variantId),
        storeProductId: new Types.ObjectId(line.storeProductId),
        sku: variant.sku,
        name: storeProduct.name,
        attributes: attributesObj,
        unitPrice: resolved.price,
        currency: resolved.currency,
        qty: line.qty,
        lineTotal: resolved.price * line.qty,
      });
    }

    // ── Totals (integer minor-unit arithmetic) ──────────────────────────────
    const subtotal = resolvedLines.reduce((sum, l) => sum + l.lineTotal, 0);
    const deliveryFee = dto.deliveryFee ?? 0;
    const total = subtotal + deliveryFee;
    const currency = resolvedLines[0]?.currency ?? country.currency;

    // ── Cash validation + change computation (Requirement 8.4) ─────────────
    let changeGiven = 0;
    if (dto.posPayment.method === "cash") {
      const paidAmount = dto.posPayment.paidAmount ?? 0;
      if (paidAmount < total) {
        throw new UnprocessableEntityException({
          code: ErrorCode.INSUFFICIENT_CASH,
          message: `Cash tendered (${paidAmount}) is less than the order total (${total})`,
        });
      }
      changeGiven = paidAmount - total;
    }

    // ── Order number (atomic per-store daily counter) ──────────────────────
    const orderNumber = await this.orderNumberService.generateOrderNumber(
      dto.storeId,
      store.code,
    );

    // ── Single-transaction stock commit + Order creation (Req 8.3c/d) ──────
    const session = await this.stockLevelModel.db.startSession();
    let order!: OrderDocument;

    try {
      await session.withTransaction(async () => {
        const [created] = await this.orderModel.create(
          [
            {
              storeId: new Types.ObjectId(dto.storeId),
              countryId: new Types.ObjectId(dto.countryId),
              fulfillingStoreId: new Types.ObjectId(dto.storeId),
              customerId: null,
              guestEmail: null,
              guestTokenHash: null,
              channel: "pos",
              customRequestId: null,
              gift: null,
              posPayment: {
                method: dto.posPayment.method,
                paidAmount: dto.posPayment.paidAmount ?? total,
                changeGiven,
              },
              deliveredAt: null,
              lines: resolvedLines.map((l) => ({
                variantId: l.variantId,
                storeProductId: l.storeProductId,
                sku: l.sku,
                name: l.name,
                attributes: l.attributes,
                unitPrice: l.unitPrice,
                currency: l.currency,
                qty: l.qty,
                lineTotal: l.lineTotal,
                // POS orders bypass the reservation pipeline entirely — no
                // Reservation document is ever created for this line.
                reservationId: null,
              })),
              deliveryFee,
              deliveryMethod: null,
              deliveryAddress: dto.deliveryAddress ?? {},
              subtotal,
              total,
              currency,
              notes: dto.notes ?? null,
              orderNumber,
              version: 0,
              // POS orders are paid immediately; they skip pending_payment.
              status: "confirmed",
            },
          ],
          { session },
        );

        order = created;

        const orderId = String((created as { _id: Types.ObjectId })._id);
        const countryIdOid = new Types.ObjectId(dto.countryId);
        const storeIdOid = new Types.ObjectId(dto.storeId);

        for (const line of resolvedLines) {
          // Atomic availability guard: the filter itself asserts both
          // onHand >= qty and (onHand - reserved) >= qty, mirroring the
          // Phase 1 reservation guard but decrementing onHand directly —
          // POS commits stock without ever creating a Reservation hold.
          const updated = await this.stockLevelModel.findOneAndUpdate(
            {
              storeId: storeIdOid,
              variantId: line.variantId,
              $expr: {
                $and: [
                  { $gte: ["$onHand", line.qty] },
                  {
                    $gte: [{ $subtract: ["$onHand", "$reserved"] }, line.qty],
                  },
                ],
              },
            },
            { $inc: { onHand: -line.qty } },
            { new: true, session },
          );

          if (!updated) {
            throw new ConflictException({
              code: ErrorCode.INSUFFICIENT_STOCK,
              message:
                `Insufficient stock to sell ${line.qty} unit(s) of variant ` +
                `${String(line.variantId)} in store ${dto.storeId} for POS order ${orderId}`,
            });
          }

          // Append-only `sale` ledger entry for this line.
          await this.stockMovementModel.create(
            [
              {
                storeId: storeIdOid,
                countryId: countryIdOid,
                variantId: line.variantId,
                type: "sale" as const,
                qty: line.qty,
                unitCost: null,
                reference: POS_SALE_MOVEMENT_REFERENCE,
                referenceId: orderId,
                notes: null,
                createdAt: new Date(),
              },
            ],
            { session },
          );
        }
      });
    } finally {
      await session.endSession();
    }

    const orderId = String((order as { _id: Types.ObjectId })._id);

    // ── Audit job `pos_order_created` (Requirement 8.5) ────────────────────
    this.auditService.enqueue({
      entity: "Order",
      entityId: orderId,
      action: "pos_order_created",
      actorId: ctx.userId,
      storeId: dto.storeId,
      countryId: dto.countryId,
      before: null,
      after: {
        channel: "pos",
        status: "confirmed",
        total,
        paymentMethod: dto.posPayment.method,
        changeGiven,
      },
    });

    // ── Receipt notification (Requirement 8.3 post-transaction step 8) ────
    this.enqueueReceiptNotification(order, ctx).catch(() => {
      // Notification enqueue failures are intentionally swallowed.
    });

    return order;
  }

  // ─── Read ──────────────────────────────────────────────────────────────────

  /**
   * List POS orders with scope-aware filtering (Requirement 8.6).
   *
   * super_admin sees every POS order; staff see only those within their
   * storeIds scope.
   */
  async listPosOrders(
    ctx: ScopeContext,
    filter?: { storeId?: string; status?: string },
  ): Promise<OrderDocument[]> {
    const query: Record<string, unknown> = { channel: "pos" };

    if (filter?.storeId) {
      query["storeId"] = new Types.ObjectId(filter.storeId);
    }
    if (filter?.status) {
      query["status"] = filter.status;
    }

    if (!ctx.roles.includes("super_admin")) {
      const scoped = ctx.storeIds.map((id) => new Types.ObjectId(id));
      query["storeId"] = filter?.storeId
        ? new Types.ObjectId(filter.storeId)
        : { $in: scoped };
    }

    return this.orderModel.find(query).exec();
  }

  /**
   * Load a POS order after enforcing caller scope (Requirement 8.6).
   *
   * Staff may read only POS orders within their storeIds scope.
   */
  async findPosOrderForCaller(
    orderId: string,
    ctx: ScopeContext,
  ): Promise<OrderDocument> {
    const order = await this.orderModel
      .findById(new Types.ObjectId(orderId))
      .exec();

    if (!order || order.channel !== "pos") {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `POS order ${orderId} not found`,
      });
    }

    if (!ctx.roles.includes("super_admin")) {
      const orderStoreId = String(order.storeId);
      if (!ctx.storeIds.includes(orderStoreId)) {
        throw new ForbiddenException({
          code: ErrorCode.SCOPE_VIOLATION,
          message: `Order belongs to store ${orderStoreId}, which is outside your scope`,
        });
      }
    }

    return order;
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /**
   * Enqueue the `order_placed` receipt notification for the staff member who
   * recorded the walk-in sale. Skipped silently when no staff email resolves.
   */
  private async enqueueReceiptNotification(
    order: OrderDocument,
    ctx: ScopeContext,
  ): Promise<void> {
    const staffUser = await this.userModel
      .findById(new Types.ObjectId(ctx.userId))
      .exec();

    const recipientEmail = staffUser?.email ?? null;
    if (!recipientEmail) return;

    const payload: SendEmailJobData = {
      templateType: POS_ORDER_PLACED_JOB_NAME,
      recipientEmail,
      data: {
        orderId: String((order as { _id: Types.ObjectId })._id),
        orderNumber: order.orderNumber,
        total: order.total,
        currency: order.currency,
        storeId: String(order.storeId),
        countryId: String(order.countryId),
        pos: true,
        changeGiven: order.posPayment?.changeGiven ?? 0,
      },
      idempotencyKey: `pos_order_placed:${String((order as { _id: Types.ObjectId })._id)}`,
      storeId: String(order.storeId),
      countryId: String(order.countryId),
    };

    await this.notificationsQueue.add(SEND_EMAIL_JOB_NAME, payload, {
      jobId: payload.idempotencyKey,
      removeOnComplete: true,
      removeOnFail: false,
      attempts: 3,
    });
  }
}
