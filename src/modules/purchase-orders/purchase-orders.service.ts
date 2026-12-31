import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  MethodNotAllowedException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { ClientSession, Model, Types } from "mongoose";

import {
  PurchaseOrder,
  PurchaseOrderDocument,
} from "./schemas/purchase-order.schema";
import {
  StockLevel,
  StockLevelDocument,
} from "../inventory/schemas/stock-level.schema";
import {
  StockMovement,
  StockMovementDocument,
} from "../inventory/schemas/stock-movement.schema";
import { SuppliersService } from "../suppliers/suppliers.service";
import { CreatePurchaseOrderDto } from "./dto/create-purchase-order.dto";
import { ReceiveStockDto } from "./dto/receive-stock.dto";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { ErrorCode } from "../../shared/types/error-codes";
import { AuditService } from "../../core/audit/audit.service";

/** Roles that may create or cancel POs (Requirement 4.2: store_manager+). */
const PO_MANAGER_ROLES: ReadonlySet<string> = new Set([
  "super_admin",
  "country_manager",
  "store_manager",
]);

/**
 * Roles that may receive stock against a PO (Requirement 4.3: store_manager+).
 */
const PO_RECEIVE_ROLES: ReadonlySet<string> = new Set([
  "super_admin",
  "country_manager",
  "store_manager",
]);

/**
 * Statuses from which stock may be received against a PO.
 * Requirements 4.3: PO must not be cancelled or already fully received.
 */
const RECEIVABLE_STATUSES = new Set(["draft", "sent", "partially_received"]);

/** Statuses from which a PO may be cancelled (Requirements 4.1). */
const CANCELLABLE_STATUSES = new Set(["draft", "sent"]);

/**
 * PurchaseOrdersService — Requirements 3.5, 4.1, 4.2, 4.3, 4.5
 *
 * Manages the PurchaseOrder lifecycle:
 *   - createPurchaseOrder: validate supplier active, compute subtotal /
 *     landedCostTotal, insert with status = draft (Requirements 3.5, 4.1, 4.2)
 *   - receiveStock: store_manager+; MongoDB transaction that increments
 *     StockLevel.onHand, updates averageCost (weighted avg), appends
 *     purchase_receipt StockMovements, updates PO line receivedQty, sets
 *     PO status to received or partially_received, enqueues audit job
 *     po_stock_received (Requirements 4.3, 4.5)
 *   - cancelPurchaseOrder: store_manager+; only from draft or sent (Requirement 4.1)
 *   - findAll: list POs scoped to storeId
 *   - findOne: get a single PO by id
 *   - delete: always HTTP 405 (Requirement 4.4)
 */
@Injectable()
export class PurchaseOrdersService {
  constructor(
    @InjectModel(PurchaseOrder.name)
    private readonly purchaseOrderModel: Model<PurchaseOrderDocument>,
    @InjectModel(StockLevel.name)
    private readonly stockLevelModel: Model<StockLevelDocument>,
    @InjectModel(StockMovement.name)
    private readonly stockMovementModel: Model<StockMovementDocument>,
    private readonly suppliersService: SuppliersService,
    private readonly auditService: AuditService,
  ) {}

  // ---------------------------------------------------------------------------
  // Create
  // ---------------------------------------------------------------------------

  /**
   * Create a new PurchaseOrder in `draft` status.
   *
   * Requirements 3.5, 4.1, 4.2:
   *   - Requires store_manager or higher.
   *   - Loads the referenced supplier; throws SUPPLIER_INACTIVE (HTTP 422) if
   *     the supplier's status is not 'active'.
   *   - Computes subtotal = sum(line.orderedQty * line.unitCost).
   *   - Computes landedCostTotal = sum(landedCosts[].amount).
   *   - Inserts the document with status = 'draft'.
   *   - Returns HTTP 201 (the controller is responsible for the status code).
   */
  async createPurchaseOrder(
    dto: CreatePurchaseOrderDto,
    ctx: ScopeContext,
  ): Promise<PurchaseOrderDocument> {
    // Requirement 4.2: store_manager+ only
    const hasManagerRole = ctx.roles.some((r) => PO_MANAGER_ROLES.has(r));
    if (!hasManagerRole) {
      throw new ForbiddenException(
        "Only store_manager or higher may create purchase orders",
      );
    }

    // Requirement 3.5: validate the referenced supplier is active
    const supplier = await this.suppliersService.findOne(dto.supplierId, ctx);
    if (supplier.status !== "active") {
      throw new UnprocessableEntityException({
        code: ErrorCode.SUPPLIER_INACTIVE,
        message:
          "The referenced supplier is inactive and cannot be used for new orders",
      });
    }

    // Requirement 4.2: compute subtotal in minor units
    const subtotal = dto.lines.reduce(
      (sum, line) => sum + line.orderedQty * line.unitCost,
      0,
    );

    // Requirement 4.2: compute landedCostTotal in minor units
    const landedCostTotal = (dto.landedCosts ?? []).reduce(
      (sum, lc) => sum + lc.amount,
      0,
    );

    const po = await this.purchaseOrderModel.create({
      supplierId: new Types.ObjectId(dto.supplierId),
      storeId: new Types.ObjectId(dto.storeId),
      countryId: new Types.ObjectId(dto.countryId),
      lines: dto.lines.map((l) => ({
        variantId: new Types.ObjectId(l.variantId),
        orderedQty: l.orderedQty,
        receivedQty: 0,
        unitCost: l.unitCost,
      })),
      landedCosts: (dto.landedCosts ?? []).map((lc) => ({
        type: lc.type,
        amount: lc.amount,
      })),
      subtotal,
      landedCostTotal,
      currency: dto.currency,
      status: "draft",
      expectedDeliveryDate: dto.expectedDeliveryDate
        ? new Date(dto.expectedDeliveryDate)
        : null,
      notes: dto.notes ?? null,
    });

    return po;
  }

  // ---------------------------------------------------------------------------
  // Receive Stock (Requirements 4.3, 4.5)
  // ---------------------------------------------------------------------------

  /**
   * Receive goods against a PurchaseOrder (Algorithm §5 from design.md).
   *
   * Requirements 4.3, 4.5:
   *   - Requires store_manager or higher.
   *   - PO must be in `draft`, `sent`, or `partially_received` status.
   *   - Runs entirely inside a single MongoDB transaction:
   *       1. For each receipt line:
   *          a. Increment StockLevel.onHand by receivedQty (upsert).
   *          b. Update StockLevel.averageCost using the weighted-average
   *             formula:
   *               newAvg = (prevOnHand * prevAvgCost + receivedQty * effectiveUnitCost)
   *                        / (prevOnHand + receivedQty)
   *             where effectiveUnitCost = line.unitCost + proRataLandedCost.
   *          c. Append a `purchase_receipt` StockMovement with
   *             unitCost = effectiveUnitCost.
   *          d. Increment PO line.receivedQty by receivedQty.
   *       2. Set PO status to `received` if all lines fully received,
   *          or `partially_received` if any line is still short.
   *   - Enqueues audit job `po_stock_received` after the commit.
   */
  async receiveStock(
    id: string,
    dto: ReceiveStockDto,
    ctx: ScopeContext,
  ): Promise<PurchaseOrderDocument> {
    // Role check: store_manager+
    if (!ctx.roles.some((r) => PO_RECEIVE_ROLES.has(r))) {
      throw new ForbiddenException(
        "Only store_manager or higher may receive stock against a purchase order",
      );
    }

    // Route param ids are client-supplied: reject non-hex values with a 400
    // instead of letting Mongoose throw a cast error (HTTP 500).
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException("id must be a valid MongoDB ObjectId");
    }

    // Load PO outside the session to perform cheap validations first.
    const po = await this.purchaseOrderModel.findById(id).exec();
    if (!po) {
      throw new NotFoundException("Purchase order not found");
    }

    // Scope guard: non-super_admins may only receive for their own stores.
    if (
      !ctx.roles.includes("super_admin") &&
      !ctx.storeIds.includes(String(po.storeId))
    ) {
      throw new ForbiddenException("Scope violation");
    }

    // Status check: must be receivable.
    if (!RECEIVABLE_STATUSES.has(po.status)) {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `Cannot receive stock against a purchase order with status '${po.status}'; expected draft, sent, or partially_received`,
      });
    }

    // Pre-compute pro-rata landed cost per unit so we can use it inside the
    // transaction without additional queries.
    const totalUnits = dto.lines.reduce((s, l) => s + l.qtyReceived, 0);
    const perUnitLanded =
      totalUnits > 0 ? Math.round(po.landedCostTotal / totalUnits) : 0;

    // Build a lookup map from dto lines (variantId string → qtyReceived).
    const receiptMap = new Map<string, number>(
      dto.lines.map((l) => [l.variantId, l.qtyReceived]),
    );

    let updated: PurchaseOrderDocument | null = null;

    const session: ClientSession =
      await this.purchaseOrderModel.db.startSession();

    try {
      await session.withTransaction(async () => {
        // Re-load the PO inside the session for a consistent snapshot.
        const doc = await this.purchaseOrderModel
          .findById(new Types.ObjectId(id))
          .session(session)
          .exec();

        if (!doc) {
          throw new NotFoundException("Purchase order not found");
        }

        for (const line of doc.lines) {
          const variantIdStr = String(line.variantId);
          const qtyReceived = receiptMap.get(variantIdStr);

          // Skip lines not mentioned in the DTO.
          if (qtyReceived === undefined || qtyReceived <= 0) {
            continue;
          }

          const effectiveUnitCost = line.unitCost + perUnitLanded;

          // ── 1a. Increment onHand (upsert) and capture the resulting document ──
          const level = await this.stockLevelModel
            .findOneAndUpdate(
              { storeId: doc.storeId, variantId: line.variantId },
              {
                $inc: { onHand: qtyReceived },
                $setOnInsert: { countryId: doc.countryId },
              },
              { upsert: true, session, new: true },
            )
            .exec();

          if (!level) {
            throw new Error(
              `Failed to upsert StockLevel for variant ${variantIdStr}`,
            );
          }

          // ── 1b. Weighted-average cost update ──
          // After the $inc, level.onHand already reflects the new total.
          // prevOnHand = level.onHand - qtyReceived
          const prevOnHand = level.onHand - qtyReceived;
          const newAvgCost =
            prevOnHand <= 0
              ? effectiveUnitCost
              : Math.round(
                  (prevOnHand * level.averageCost +
                    qtyReceived * effectiveUnitCost) /
                    (prevOnHand + qtyReceived),
                );

          await this.stockLevelModel
            .findByIdAndUpdate(
              level._id,
              { $set: { averageCost: newAvgCost } },
              { session },
            )
            .exec();

          // ── 1c. Append purchase_receipt StockMovement ──
          await this.stockMovementModel.create(
            [
              {
                storeId: doc.storeId,
                countryId: doc.countryId,
                variantId: line.variantId,
                type: "receive" as const,
                qty: qtyReceived,
                unitCost: effectiveUnitCost,
                reference: `po:${doc._id}`,
                referenceId: String(doc._id),
                notes: null,
                createdAt: new Date(),
              },
            ],
            { session },
          );

          // ── 1d. Increment PO line.receivedQty ──
          line.receivedQty = (line.receivedQty ?? 0) + qtyReceived;
        }

        // ── 2. Update PO status ──
        const allReceived = doc.lines.every(
          (l) => l.receivedQty >= l.orderedQty,
        );
        doc.status = allReceived ? "received" : "partially_received";

        updated = await this.purchaseOrderModel
          .findByIdAndUpdate(
            new Types.ObjectId(id),
            { $set: { lines: doc.lines, status: doc.status } },
            { new: true, session },
          )
          .exec();

        if (!updated) {
          throw new NotFoundException("Purchase order not found");
        }
      });
    } finally {
      await session.endSession();
    }

    if (!updated) {
      throw new NotFoundException("Purchase order not found after transaction");
    }

    // Requirement 4.5: enqueue audit job after the transaction commits.
    this.auditService.enqueue({
      entity: "PurchaseOrder",
      entityId: id,
      action: "po_stock_received",
      actorId: ctx.userId,
      storeId: String(po.storeId),
      countryId: String(po.countryId),
      before: { status: po.status },
      after: { status: (updated as PurchaseOrderDocument).status },
    });

    return updated as PurchaseOrderDocument;
  }

  // ---------------------------------------------------------------------------
  // Cancel
  // ---------------------------------------------------------------------------

  /**
   * Cancel a PurchaseOrder.
   *
   * Requirements 4.1: only allowed when status is `draft` or `sent`.
   * No stock changes are made on cancellation.
   * Requires store_manager or higher.
   */
  async cancelPurchaseOrder(
    id: string,
    ctx: ScopeContext,
  ): Promise<PurchaseOrderDocument> {
    // Role check: store_manager+
    const hasManagerRole = ctx.roles.some((r) => PO_MANAGER_ROLES.has(r));
    if (!hasManagerRole) {
      throw new ForbiddenException(
        "Only store_manager or higher may cancel purchase orders",
      );
    }

    // Route param ids are client-supplied: reject non-hex values with a 400
    // instead of letting Mongoose throw a cast error (HTTP 500).
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException("id must be a valid MongoDB ObjectId");
    }

    const po = await this.purchaseOrderModel.findById(id).exec();
    if (!po) {
      throw new NotFoundException("Purchase order not found");
    }

    // Scope guard: non-super_admins may only cancel POs for their stores
    if (
      !ctx.roles.includes("super_admin") &&
      !ctx.storeIds.includes(String(po.storeId))
    ) {
      throw new ForbiddenException("Scope violation");
    }

    if (!CANCELLABLE_STATUSES.has(po.status)) {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `A purchase order with status '${po.status}' cannot be cancelled; only draft or sent orders may be cancelled`,
      });
    }

    po.status = "cancelled";
    await po.save();
    return po;
  }

  // ---------------------------------------------------------------------------
  // List / Get
  // ---------------------------------------------------------------------------

  /**
   * List PurchaseOrders.
   *
   * Always scoped to the caller's storeId(s) unless the caller is a
   * super_admin.  An explicit `storeId` query parameter further narrows
   * results.
   */
  async findAll(
    query: { storeId?: string; status?: string; supplierId?: string },
    ctx: ScopeContext,
  ): Promise<PurchaseOrderDocument[]> {
    const filter: Record<string, unknown> = {};

    if (ctx.roles.includes("super_admin")) {
      // super_admin may pass an optional storeId filter
      if (query.storeId) {
        // Client-supplied filter value: invalid ids are a 400, not a cast throw
        if (!Types.ObjectId.isValid(query.storeId)) {
          throw new BadRequestException(
            "storeId must be a valid MongoDB ObjectId",
          );
        }
        filter["storeId"] = new Types.ObjectId(query.storeId);
      }
    } else {
      // All other roles are scoped to their own stores. Scope ids come from
      // the JWT and may be absent or non-hex (e.g. the "global" company
      // sentinel), so filter them to valid ObjectIds instead of casting.
      if (query.storeId) {
        if (!Types.ObjectId.isValid(query.storeId)) {
          throw new BadRequestException(
            "storeId must be a valid MongoDB ObjectId",
          );
        }
        filter["storeId"] = new Types.ObjectId(query.storeId);
      } else {
        filter["storeId"] = {
          $in: ctx.storeIds
            .filter((s) => Types.ObjectId.isValid(s))
            .map((s) => new Types.ObjectId(s)),
        };
      }
    }

    if (query.status) {
      filter["status"] = query.status;
    }

    if (query.supplierId) {
      // Client-supplied filter value: invalid ids are a 400, not a cast throw
      if (!Types.ObjectId.isValid(query.supplierId)) {
        throw new BadRequestException(
          "supplierId must be a valid MongoDB ObjectId",
        );
      }
      filter["supplierId"] = new Types.ObjectId(query.supplierId);
    }

    return this.purchaseOrderModel.find(filter).sort({ createdAt: -1 }).exec();
  }

  /**
   * Get a single PurchaseOrder by id.
   *
   * Throws NotFoundException if the PO does not exist.
   * Non-super_admins may only view POs for their stores.
   */
  async findOne(id: string, ctx: ScopeContext): Promise<PurchaseOrderDocument> {
    // Route param ids are client-supplied: reject non-hex values with a 400
    // instead of letting Mongoose throw a cast error (HTTP 500).
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException("id must be a valid MongoDB ObjectId");
    }

    const po = await this.purchaseOrderModel.findById(id).exec();
    if (!po) {
      throw new NotFoundException("Purchase order not found");
    }

    // Scope guard
    if (
      !ctx.roles.includes("super_admin") &&
      !ctx.storeIds.includes(String(po.storeId))
    ) {
      throw new ForbiddenException("Scope violation");
    }

    return po;
  }

  // ---------------------------------------------------------------------------
  // No hard delete
  // ---------------------------------------------------------------------------

  /**
   * Hard-delete is not permitted.
   *
   * Requirement 4.4: always returns HTTP 405.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  delete(_id: string): never {
    throw new MethodNotAllowedException("Purchase orders cannot be deleted");
  }
}
