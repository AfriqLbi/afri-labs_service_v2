import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { ClientSession, Model, Types } from "mongoose";
import { Counter, CounterDocument } from "../inventory/schemas/counter.schema";
import { Transfer, TransferDocument } from "./schemas/transfer.schema";
import { Store, StoreDocument } from "../organisation/schemas/store.schema";
import {
  StockLevel,
  StockLevelDocument,
} from "../inventory/schemas/stock-level.schema";
import {
  StockMovement,
  StockMovementDocument,
} from "../inventory/schemas/stock-movement.schema";
import { AuditService } from "../../core/audit/audit.service";
import { ErrorCode } from "../../shared/types/error-codes";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CreateTransferDto } from "./dto/create-transfer.dto";
import { ShipTransferDto } from "./dto/ship-transfer.dto";
import { ReceiveTransferDto } from "./dto/receive-transfer.dto";
import { ResolveDiscrepancyDto } from "./dto/resolve-discrepancy.dto";

/**
 * Bounded retry count for the Counter upsert race.
 *
 * `findOneAndUpdate({ $inc: { seq: 1 } }, { upsert: true })` is a single
 * atomic operation, but two concurrent first-of-day calls can both miss the
 * (storeId, date) key and race on the upsert insert. The unique
 * `{ storeId, date }` index converts that race into a duplicate-key error
 * (MongoDB code 11000) for exactly one caller; a retry then hits the now
 * existing document and succeeds via the plain atomic `$inc` path.
 */
const MAX_UPSERT_ATTEMPTS = 3;

/**
 * Format the UTC calendar day of `now` as YYYYMMDD.
 */
export function utcDateKey(now: Date): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const day = String(now.getUTCDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

function isDuplicateKeyError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const coded = err as { code?: unknown; message?: unknown };
  if (coded.code === 11000) return true;
  return typeof coded.message === "string" && coded.message.includes("E11000");
}

/**
 * TransfersService — owns transfer lifecycle and reference generation.
 *
 * Reference format: `TRF-{STORE_CODE}-{YYYYMMDD}-{SEQ4}` (Requirement 1.2).
 *
 * The sequence counter reuses the same Counter collection and atomic
 * `findOneAndUpdate({ $inc: { seq: 1 } }, { upsert: true })` pattern
 * established by OrderNumberService, using a discriminator key that includes
 * both the store identifier and the date so sequences are independent per
 * store per day: `transfer-{storeId}-{YYYYMMDD}`.
 *
 * The Counter schema has a unique compound index on `{ storeId, date }`.
 * To fit into that index the storeId field carries the string
 * `"transfer-{storeId}"` as a synthetic ObjectId-shaped key while `date`
 * carries the YYYYMMDD string — matching the same shape the order counter
 * uses so no schema changes are required.
 *
 * Because `storeId` on the Counter is typed `ObjectId`, the transfer counter
 * uses a dedicated `name` / `key` discriminator stored in the `date` field
 * as `"transfer-{storeId}-{YYYYMMDD}"` and a fixed synthetic ObjectId for
 * `storeId` derived from the storeId string. This keeps the unique index
 * on `{ storeId, date }` collision-free between order and transfer counters.
 */

/** Roles that meet the store_manager+ threshold. */
const MANAGER_ROLES: ReadonlySet<string> = new Set([
  "store_manager",
  "country_manager",
  "super_admin",
]);

@Injectable()
export class TransfersService {
  constructor(
    @InjectModel(Counter.name)
    private readonly counterModel: Model<CounterDocument>,
    @InjectModel(Transfer.name)
    private readonly transferModel: Model<TransferDocument>,
    @InjectModel(Store.name)
    private readonly storeModel: Model<StoreDocument>,
    @InjectModel(StockLevel.name)
    private readonly stockLevelModel: Model<StockLevelDocument>,
    @InjectModel(StockMovement.name)
    private readonly stockMovementModel: Model<StockMovementDocument>,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Generate a unique transfer reference in the format
   * `TRF-{STORE_CODE}-{YYYYMMDD}-{SEQ4}`.
   *
   * Uses the shared Counter collection with discriminator key
   * `transfer-{storeId}-{YYYYMMDD}` stored in the `date` field, combined
   * with the storeId ObjectId, to keep transfer counters isolated from
   * order counters on the same `{ storeId, date }` unique index.
   *
   * @param storeCode  Human-readable store code (e.g. `"LAG"`).
   * @param storeId    MongoDB ObjectId string of the source (from) store.
   * @param session    Optional MongoDB ClientSession for transactional callers.
   */
  async generateReference(
    storeCode: string,
    storeId: string,
    session?: ClientSession,
  ): Promise<string> {
    const yyyymmdd = utcDateKey(new Date());
    // Use a composite date discriminator so transfer counters are keyed
    // separately from order counters that use a plain YYYYMMDD date string.
    const dateKey = `transfer-${storeId}-${yyyymmdd}`;

    let counter: CounterDocument | null = null;
    for (let attempt = 1; attempt <= MAX_UPSERT_ATTEMPTS; attempt++) {
      try {
        counter = await this.counterModel.findOneAndUpdate(
          { storeId: new Types.ObjectId(storeId), date: dateKey },
          { $inc: { seq: 1 } },
          { new: true, upsert: true, session },
        );
        break;
      } catch (err) {
        // Duplicate-key race on the unique { storeId, date } index during the
        // upsert insert — safe to retry; the next attempt increments the
        // document the winning racer created.
        if (!isDuplicateKeyError(err) || attempt === MAX_UPSERT_ATTEMPTS) {
          throw err;
        }
      }
    }

    if (!counter) {
      throw new Error(
        "TransfersService.generateReference failed to obtain a counter document",
      );
    }

    const seq = String(counter.seq).padStart(4, "0");
    return `TRF-${storeCode}-${yyyymmdd}-${seq}`;
  }

  // ─── Lifecycle transitions ──────────────────────────────────────────────────

  /**
   * Create a Transfer draft (Requirement 1.2).
   *
   * Inserts a new Transfer with `status = draft`, generates a unique reference,
   * and sets `requestedBy` from the caller's context.
   *
   * The source store (`fromStoreId`) is loaded to obtain its `code` for
   * reference generation. `countryId` and `companyId` are derived from that
   * store document so callers cannot inject mismatched scope values.
   */
  async createTransfer(
    dto: CreateTransferDto,
    ctx: ScopeContext,
  ): Promise<TransferDocument> {
    const store = await this.storeModel
      .findById(new Types.ObjectId(dto.fromStoreId))
      .exec();

    if (!store) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Store ${dto.fromStoreId} not found`,
      });
    }

    const reference = await this.generateReference(store.code, dto.fromStoreId);

    const doc = await this.transferModel.create({
      fromStoreId: new Types.ObjectId(dto.fromStoreId),
      toStoreId: new Types.ObjectId(dto.toStoreId),
      countryId: store.countryId,
      companyId: store.companyId,
      lines: dto.lines.map((line) => ({
        variantId: new Types.ObjectId(line.variantId),
        qtyRequested: line.qtyRequested,
        qtyShipped: 0,
        qtyReceived: 0,
        unitCost: line.unitCost ?? 0,
        variance: 0,
      })),
      status: "draft",
      reference,
      requestedBy: new Types.ObjectId(ctx.userId),
      approvedBy: null,
      approvedAt: null,
      shippedAt: null,
      receivedAt: null,
      landedCostTotal: dto.landedCostTotal ?? 0,
      notes: dto.notes ?? null,
    });

    return doc;
  }

  /**
   * Submit a Transfer for approval (`draft → requested`).
   *
   * Requires `store_manager+` role (Requirement 1.6 / design.md state machine).
   * Throws `TRANSFER_TRANSITION_INVALID` if the Transfer is not in `draft`
   * status.
   */
  async requestTransfer(
    id: string,
    ctx: ScopeContext,
  ): Promise<TransferDocument> {
    this.assertManagerRole(ctx);

    const doc = await this.findById(id);

    if (doc.status !== "draft") {
      throw new UnprocessableEntityException({
        code: ErrorCode.TRANSFER_TRANSITION_INVALID,
        message: `Cannot transition Transfer from '${doc.status}' to 'requested'; expected status 'draft'`,
      });
    }

    const updated = await this.transferModel
      .findByIdAndUpdate(
        new Types.ObjectId(id),
        { $set: { status: "requested" } },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Transfer ${id} not found`,
      });
    }

    return updated;
  }

  /**
   * Approve a Transfer (`requested → approved`).
   *
   * CRITICAL: The role check runs BEFORE any state validation — a non-super_admin
   * caller receives HTTP 403 with `TRANSFER_APPROVAL_FORBIDDEN` immediately,
   * regardless of the Transfer's current status (Requirement 1.6, design.md
   * Notes: "super_admin-exclusive approval check … MUST run before any
   * state-machine validation").
   *
   * On success, sets `approvedBy`, `approvedAt`, and enqueues the
   * `transfer_approved` audit job (Requirement 1.8).
   */
  async approveTransfer(
    id: string,
    ctx: ScopeContext,
  ): Promise<TransferDocument> {
    // Role check FIRST — before any database read (Requirement 1.6).
    if (!ctx.roles.includes("super_admin")) {
      throw new ForbiddenException({
        code: ErrorCode.TRANSFER_APPROVAL_FORBIDDEN,
        message: "Only super_admin may approve a Transfer",
      });
    }

    const doc = await this.findById(id);

    if (doc.status !== "requested") {
      throw new UnprocessableEntityException({
        code: ErrorCode.TRANSFER_TRANSITION_INVALID,
        message: `Cannot transition Transfer from '${doc.status}' to 'approved'; expected status 'requested'`,
      });
    }

    const approvedAt = new Date();

    const updated = await this.transferModel
      .findByIdAndUpdate(
        new Types.ObjectId(id),
        {
          $set: {
            status: "approved",
            approvedBy: new Types.ObjectId(ctx.userId),
            approvedAt,
          },
        },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Transfer ${id} not found`,
      });
    }

    // Enqueue audit job (Requirement 1.8).
    this.auditService.enqueue({
      entity: "Transfer",
      entityId: id,
      action: "transfer_approved",
      actorId: ctx.userId,
      storeId: String(doc.fromStoreId),
      countryId: String(doc.countryId),
      before: { status: "requested" },
      after: {
        status: "approved",
        approvedBy: ctx.userId,
        approvedAt: approvedAt.toISOString(),
      },
    });

    return updated;
  }

  /**
   * Reject a Transfer (`requested → rejected`).
   *
   * Requires `super_admin` role. Throws `TRANSFER_TRANSITION_INVALID` if the
   * Transfer is not in `requested` status.
   */
  async rejectTransfer(
    id: string,
    ctx: ScopeContext,
  ): Promise<TransferDocument> {
    if (!ctx.roles.includes("super_admin")) {
      throw new ForbiddenException({
        code: ErrorCode.FORBIDDEN,
        message: "Only super_admin may reject a Transfer",
      });
    }

    const doc = await this.findById(id);

    if (doc.status !== "requested") {
      throw new UnprocessableEntityException({
        code: ErrorCode.TRANSFER_TRANSITION_INVALID,
        message: `Cannot transition Transfer from '${doc.status}' to 'rejected'; expected status 'requested'`,
      });
    }

    const updated = await this.transferModel
      .findByIdAndUpdate(
        new Types.ObjectId(id),
        { $set: { status: "rejected" } },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Transfer ${id} not found`,
      });
    }

    return updated;
  }

  // ─── Read ───────────────────────────────────────────────────────────────────

  /**
   * Dispatch a Transfer (`approved → shipped`) with a MongoDB transaction
   * (Requirement 1.3).
   *
   * Role: `store_manager+` on the fromStore.
   *
   * For each line in the dto:
   *   1. Attempt a conditional `findOneAndUpdate` on the source StockLevel
   *      guarded by `{ $expr: { $gte: ['$onHand', qtyShipped] } }`.
   *      If the update returns null (stock insufficient), abort the session
   *      and throw `TRANSFER_INSUFFICIENT_STOCK` (HTTP 422).
   *   2. Write a `transfer_out` StockMovement on the source store.
   *   3. Increment `inTransit` on the destination StockLevel (upsert).
   *
   * After processing all lines:
   *   - Update Transfer lines with `qtyShipped` values from the dto.
   *   - Set `status = shipped`, `shippedAt = new Date()`.
   *
   * Enqueues the `transfer_shipped` audit job after a successful commit.
   */
  async shipTransfer(
    id: string,
    dto: ShipTransferDto,
    ctx: ScopeContext,
  ): Promise<TransferDocument> {
    this.assertManagerRole(ctx);

    // Load Transfer outside the session first so we can validate status cheaply.
    const transfer = await this.findById(id);

    if (transfer.status !== "approved") {
      throw new UnprocessableEntityException({
        code: ErrorCode.TRANSFER_TRANSITION_INVALID,
        message: `Cannot ship Transfer from status '${transfer.status}'; expected 'approved'`,
      });
    }

    // Build a lookup map from the DTO lines for quick access inside the loop.
    const dtoLineMap = new Map<
      string,
      { qtyShipped: number; unitCost?: number }
    >(
      dto.lines.map((l) => [
        l.variantId,
        { qtyShipped: l.qtyShipped, unitCost: l.unitCost },
      ]),
    );

    const session: ClientSession = await this.transferModel.db.startSession();

    let updated: TransferDocument | null = null;

    try {
      await session.withTransaction(async () => {
        // Re-load Transfer inside the session for a consistent snapshot.
        const doc = await this.transferModel
          .findById(new Types.ObjectId(id))
          .session(session)
          .exec();

        if (!doc) {
          throw new NotFoundException({
            code: ErrorCode.NOT_FOUND,
            message: `Transfer ${id} not found`,
          });
        }

        for (const line of doc.lines) {
          const variantIdStr = String(line.variantId);
          const dtoLine = dtoLineMap.get(variantIdStr);

          // Lines not mentioned in the DTO keep their existing qtyShipped (0).
          if (!dtoLine || dtoLine.qtyShipped === 0) {
            continue;
          }

          const { qtyShipped, unitCost } = dtoLine;

          // ── 1. Deduct from source store (guarded by onHand >= qtyShipped) ──
          const sourceLevel = await this.stockLevelModel
            .findOneAndUpdate(
              {
                storeId: doc.fromStoreId,
                variantId: line.variantId,
                $expr: { $gte: ["$onHand", qtyShipped] },
              },
              { $inc: { onHand: -qtyShipped } },
              { new: true, session },
            )
            .exec();

          if (!sourceLevel) {
            // Guard failed: either the StockLevel document does not exist or
            // onHand < qtyShipped. Throw to abort the transaction.
            throw new UnprocessableEntityException({
              code: ErrorCode.TRANSFER_INSUFFICIENT_STOCK,
              message: `Insufficient stock for variant ${variantIdStr} at source store`,
            });
          }

          // ── 2. Write transfer_out StockMovement on source store ──
          await this.stockMovementModel.create(
            [
              {
                storeId: doc.fromStoreId,
                countryId: doc.countryId,
                variantId: line.variantId,
                type: "transfer_out" as const,
                qty: qtyShipped,
                unitCost: unitCost ?? line.unitCost ?? null,
                reference: doc.reference,
                referenceId: String(doc._id),
                notes: null,
                createdAt: new Date(),
              },
            ],
            { session },
          );

          // ── 3. Increment inTransit on destination store (upsert) ──
          await this.stockLevelModel
            .findOneAndUpdate(
              { storeId: doc.toStoreId, variantId: line.variantId },
              {
                $inc: { inTransit: qtyShipped },
                $setOnInsert: { countryId: doc.countryId },
              },
              { upsert: true, session },
            )
            .exec();

          // Update the line's qtyShipped (mutate embedded sub-document).
          line.qtyShipped = qtyShipped;
          if (unitCost !== undefined) {
            line.unitCost = unitCost;
          }
        }

        // ── 4. Persist updated lines + status transition ──
        updated = await this.transferModel
          .findByIdAndUpdate(
            new Types.ObjectId(id),
            {
              $set: {
                lines: doc.lines,
                status: "shipped",
                shippedAt: new Date(),
                ...(dto.notes !== undefined && dto.notes !== null
                  ? { notes: dto.notes }
                  : {}),
              },
            },
            { new: true, session },
          )
          .exec();

        if (!updated) {
          throw new NotFoundException({
            code: ErrorCode.NOT_FOUND,
            message: `Transfer ${id} not found`,
          });
        }
      });
    } finally {
      await session.endSession();
    }

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Transfer ${id} not found after ship transaction`,
      });
    }

    // Enqueue audit job after the transaction commits successfully.
    this.auditService.enqueue({
      entity: "Transfer",
      entityId: id,
      action: "transfer_shipped",
      actorId: ctx.userId,
      storeId: String(transfer.fromStoreId),
      countryId: String(transfer.countryId),
      before: { status: "approved" },
      after: {
        status: "shipped",
        shippedAt: (updated as TransferDocument).shippedAt,
      },
    });

    return updated as TransferDocument;
  }

  /**
   * Receive goods from a shipped Transfer (`shipped → closed | discrepancy`).
   *
   * Requirements 1.4, 1.5.
   *
   * Role: `store_manager+` on toStore.
   * Pre-condition: Transfer must be in `shipped` status.
   *
   * Within a single MongoDB transaction for each line:
   *   1. Decrement `inTransit` by `qtyShipped` and increment `onHand` by
   *      `qtyReceived` on the destination StockLevel.
   *   2. Update `averageCost` using the standard weighted-average formula.
   *   3. Write a `transfer_in` StockMovement on the destination store.
   *   4. Set `line.qtyReceived` and compute `variance = qtyShipped - qtyReceived`.
   *
   * After processing all lines:
   *   - If ANY variance !== 0 → `status = discrepancy`.
   *   - Otherwise → `status = closed`, `receivedAt = new Date()`.
   *
   * Note: per design.md Algorithm §3, `receivedAt` is set for both outcomes
   * (the timestamp records when receipt was processed). The design spec uses
   * `status = received` only as an intermediate — but here we follow the
   * task description: set `received` → never actually; task says go directly
   * to `discrepancy` or `closed`. We set `receivedAt` in both cases.
   *
   * Enqueues the `transfer_received` audit job after the transaction commits.
   */
  async receiveTransfer(
    id: string,
    dto: ReceiveTransferDto,
    ctx: ScopeContext,
  ): Promise<TransferDocument> {
    this.assertManagerRole(ctx);

    // Validate status before opening a session for a cheap early exit.
    const transfer = await this.findById(id);

    if (transfer.status !== "shipped") {
      throw new UnprocessableEntityException({
        code: ErrorCode.TRANSFER_TRANSITION_INVALID,
        message: `Cannot receive Transfer from status '${transfer.status}'; expected 'shipped'`,
      });
    }

    // Build a lookup map of received quantities from the DTO.
    const dtoLineMap = new Map<string, number>(
      dto.lines.map((l) => [l.variantId, l.qtyReceived]),
    );

    const session: ClientSession = await this.transferModel.db.startSession();
    let updated: TransferDocument | null = null;

    try {
      await session.withTransaction(async () => {
        // Re-load inside the session for a consistent snapshot.
        const doc = await this.transferModel
          .findById(new Types.ObjectId(id))
          .session(session)
          .exec();

        if (!doc) {
          throw new NotFoundException({
            code: ErrorCode.NOT_FOUND,
            message: `Transfer ${id} not found`,
          });
        }

        // Per design.md Algorithm §3: compute per-unit landed cost once
        // using the total qty received across all lines.
        const totalQtyReceived = dto.lines.reduce(
          (sum, l) => sum + l.qtyReceived,
          0,
        );
        const perUnitLandedCost =
          totalQtyReceived > 0
            ? Math.round(doc.landedCostTotal / totalQtyReceived)
            : 0;

        let hasVariance = false;

        for (const line of doc.lines) {
          const variantIdStr = String(line.variantId);
          const qtyReceived = dtoLineMap.get(variantIdStr) ?? 0;
          const variance = line.qtyShipped - qtyReceived;

          if (variance !== 0) hasVariance = true;

          // ── 1. Decrement inTransit, increment onHand at destination ──
          const level = await this.stockLevelModel
            .findOneAndUpdate(
              { storeId: doc.toStoreId, variantId: line.variantId },
              {
                $inc: {
                  inTransit: -line.qtyShipped,
                  onHand: qtyReceived,
                },
              },
              { new: true, session },
            )
            .exec();

          if (level && qtyReceived > 0) {
            // ── 2. Update averageCost (weighted-average formula) ──
            // `level.onHand` already reflects the increment (`new: true`),
            // so the pre-receive quantity is level.onHand - qtyReceived.
            const prevOnHand = level.onHand - qtyReceived;
            const unitCost = perUnitLandedCost + line.unitCost;
            const newAvgCost =
              prevOnHand <= 0
                ? unitCost
                : Math.round(
                    (prevOnHand * level.averageCost + qtyReceived * unitCost) /
                      (prevOnHand + qtyReceived),
                  );

            await this.stockLevelModel
              .findByIdAndUpdate(
                level._id,
                { $set: { averageCost: newAvgCost } },
                { session },
              )
              .exec();

            // ── 3. Write transfer_in StockMovement on destination store ──
            await this.stockMovementModel.create(
              [
                {
                  storeId: doc.toStoreId,
                  countryId: doc.countryId,
                  variantId: line.variantId,
                  type: "transfer_in" as const,
                  qty: qtyReceived,
                  unitCost,
                  reference: doc.reference,
                  referenceId: String(doc._id),
                  notes: null,
                  createdAt: new Date(),
                },
              ],
              { session },
            );
          }

          // ── 4. Record received quantity and variance on the line ──
          line.qtyReceived = qtyReceived;
          line.variance = variance;
        }

        // ── 5. Determine final status and persist ──
        const newStatus = hasVariance ? "discrepancy" : "closed";
        const receivedAt = new Date();

        updated = await this.transferModel
          .findByIdAndUpdate(
            new Types.ObjectId(id),
            {
              $set: {
                lines: doc.lines,
                status: newStatus,
                receivedAt,
                ...(dto.notes !== undefined && dto.notes !== null
                  ? { notes: dto.notes }
                  : {}),
              },
            },
            { new: true, session },
          )
          .exec();

        if (!updated) {
          throw new NotFoundException({
            code: ErrorCode.NOT_FOUND,
            message: `Transfer ${id} not found`,
          });
        }
      });
    } finally {
      await session.endSession();
    }

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Transfer ${id} not found after receive transaction`,
      });
    }

    const result = updated as TransferDocument;

    // Enqueue audit job after the transaction commits successfully.
    this.auditService.enqueue({
      entity: "Transfer",
      entityId: id,
      action: "transfer_received",
      actorId: ctx.userId,
      storeId: String(transfer.toStoreId),
      countryId: String(transfer.countryId),
      before: { status: "shipped" },
      after: {
        status: result.status,
        receivedAt: result.receivedAt,
      },
    });

    return result;
  }

  // ─── Read ───────────────────────────────────────────────────────────────────

  /**
   * Load a single Transfer by id; throws NotFoundException when missing.
   */
  async findById(id: string): Promise<TransferDocument> {
    const doc = await this.transferModel
      .findById(new Types.ObjectId(id))
      .exec();

    if (!doc) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Transfer ${id} not found`,
      });
    }

    return doc;
  }

  // ─── List ───────────────────────────────────────────────────────────────────

  async findAll(
    query: { fromStoreId?: string; toStoreId?: string; status?: string },
    ctx: ScopeContext,
  ): Promise<TransferDocument[]> {
    const filter: Record<string, unknown> = {};
    if (!ctx.roles.includes("super_admin")) {
      const storeIds = ctx.storeIds.map((s) => new Types.ObjectId(s));
      filter["$or"] = [
        { fromStoreId: { $in: storeIds } },
        { toStoreId: { $in: storeIds } },
      ];
    }
    if (query.fromStoreId)
      filter["fromStoreId"] = new Types.ObjectId(query.fromStoreId);
    if (query.toStoreId)
      filter["toStoreId"] = new Types.ObjectId(query.toStoreId);
    if (query.status) filter["status"] = query.status;
    return this.transferModel.find(filter).sort({ createdAt: -1 }).exec();
  }

  // ─── Resolve Discrepancy ────────────────────────────────────────────────────

  /**
   * Resolve a Transfer discrepancy (Requirements 1.5).
   *
   * Requires `super_admin`.
   * - `accept`    → status = closed, no stock changes.
   * - `write_off` → write `loss` StockMovement on fromStore for each line
   *                 where variance > 0 (more shipped than received); then
   *                 status = closed.
   */
  async resolveDiscrepancy(
    id: string,
    dto: ResolveDiscrepancyDto,
    ctx: ScopeContext,
  ): Promise<TransferDocument> {
    if (!ctx.roles.includes("super_admin")) {
      throw new ForbiddenException({
        code: ErrorCode.TRANSFER_APPROVAL_FORBIDDEN,
        message: "Only super_admin may resolve a Transfer discrepancy",
      });
    }

    const doc = await this.findById(id);

    if (doc.status !== "discrepancy") {
      throw new UnprocessableEntityException({
        code: ErrorCode.TRANSFER_TRANSITION_INVALID,
        message: `Cannot resolve discrepancy on Transfer with status '${doc.status}'`,
      });
    }

    if (dto.resolution === "write_off") {
      const session: ClientSession = await this.transferModel.db.startSession();
      try {
        await session.withTransaction(async () => {
          for (const line of doc.lines) {
            if (line.variance > 0) {
              await this.stockMovementModel.create(
                [
                  {
                    storeId: doc.fromStoreId,
                    countryId: doc.countryId,
                    variantId: line.variantId,
                    type: "loss" as const,
                    qty: line.variance,
                    unitCost: line.unitCost,
                    reference: doc.reference,
                    referenceId: String(doc._id),
                    notes: dto.notes ?? null,
                    createdAt: new Date(),
                  },
                ],
                { session },
              );
            }
          }
          await this.transferModel
            .findByIdAndUpdate(
              doc._id,
              {
                $set: {
                  status: "closed",
                  ...(dto.notes ? { notes: dto.notes } : {}),
                },
              },
              { session },
            )
            .exec();
        });
      } finally {
        await session.endSession();
      }
    } else {
      await this.transferModel
        .findByIdAndUpdate(doc._id, {
          $set: {
            status: "closed",
            ...(dto.notes ? { notes: dto.notes } : {}),
          },
        })
        .exec();
    }

    this.auditService.enqueue({
      entity: "Transfer",
      entityId: id,
      action: "transfer_discrepancy_resolved",
      actorId: ctx.userId,
      storeId: String(doc.fromStoreId),
      countryId: String(doc.countryId),
      before: { status: "discrepancy" },
      after: { status: "closed", resolution: dto.resolution },
    });

    return await this.findById(id);
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /**
   * Assert that the caller holds a store_manager-or-higher role.
   * Throws ForbiddenException otherwise.
   */
  private assertManagerRole(ctx: ScopeContext): void {
    if (!ctx.roles.some((r) => MANAGER_ROLES.has(r))) {
      throw new ForbiddenException({
        code: ErrorCode.FORBIDDEN,
        message: "Only store_manager or higher may perform this action",
      });
    }
  }
}
