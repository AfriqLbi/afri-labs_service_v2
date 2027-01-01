import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { InjectQueue } from "@nestjs/bullmq";
import { Model, Types } from "mongoose";
import { Queue } from "bullmq";
import { StockLevel, StockLevelDocument } from "./schemas/stock-level.schema";
import { Reservation, ReservationDocument } from "./schemas/reservation.schema";
import {
  StockMovement,
  StockMovementDocument,
} from "./schemas/stock-movement.schema";
import { Store, StoreDocument } from "../organisation/schemas/store.schema";
import {
  Order,
  OrderDocument,
  OrderStatus,
} from "../orders/schemas/order.schema";
import { OrderStateMachine } from "../orders/order-state-machine";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { ErrorCode } from "../../shared/types/error-codes";
import { AccountingPeriod } from "../accounting/schemas/accounting-period.schema";
import { assertPeriodOpen } from "../accounting/utils/period-close-lock";

/**
 * How long a freshly created reservation holds stock before the delayed
 * release job / expiry sweeper frees it. Checkout holds are short-lived by
 * design: payment windows for the Phase 1 gateways settle (or abandon) well
 * inside 30 minutes, after which pending_payment orders expire and their
 * stock returns to the sellable pool (Requirement 21.4).
 */
export const RESERVATION_HOLD_MS = 30 * 60 * 1000;

/** BullMQ job name consumed by the release processor (Task 18.3). */
export const RELEASE_RESERVATION_JOB_NAME = "release-reservation";

/** Ledger reference written on `sale` movements produced by commit(). */
export const SALE_MOVEMENT_REFERENCE = "order_payment_confirmed";
/** Ledger reference written on `reservation_release` movements from release(). */
export const RELEASE_MOVEMENT_REFERENCE = "reservation-release";

/** Default commit-transaction retry ceiling (Requirement 22.2). */
export const COMMIT_MAX_ATTEMPTS = 3;
/** Default exponential backoff base in ms: 50, 100, 200 across attempts. */
export const COMMIT_BACKOFF_BASE_MS = 50;

/** One order line to place a hold for. `storeId` is the fulfilling store. */
export interface ReservationLine {
  storeId: string;
  variantId: string;
  qty: number;
}

export interface ReserveOptions {
  /**
   * Absolute hold-expiry timestamp. Defaults to
   * `now + RESERVATION_HOLD_MS`. OrdersService may pass its own window
   * (e.g. aligned with the payment session) in later tasks.
   */
  expiresAt?: Date;
}

/** Result of release(): the reservation doc plus whether writes occurred. */
export interface ReleaseResult {
  reservation: ReservationDocument;
  /** false when the hold was already released/committed/expired (no-op). */
  released: boolean;
}

/** Result of commit(): the Order's post-commit status plus committed holds. */
export interface CommitResult {
  orderStatus: OrderStatus;
  committed: ReservationDocument[];
}

export interface CommitOptions {
  /** Retry ceiling for transient transaction errors (default 3). */
  maxAttempts?: number;
  /** Exponential backoff base in ms — delay = base * 2^attempt (default 50). */
  backoffBaseMs?: number;
  /** Injectable sleep for tests; defaults to a real setTimeout-based delay. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Best-effort classification of retryable MongoDB transaction failures.
 *
 * Retrying is only meaningful for errors MongoDB itself marks as transient
 * (TransientTransactionError / UnknownTransactionCommitResult labels) or for
 * network-class driver failures. Business errors (insufficient stock, bad
 * transitions) must surface immediately so the BullMQ worker dead-letters
 * them rather than hammering retries.
 */
export function isTransientTransactionError(err: unknown): boolean {
  const e = err as {
    name?: string;
    message?: string;
    errmsg?: string;
    errorLabels?: unknown;
  };

  const labels = e?.errorLabels;
  if (Array.isArray(labels)) {
    if (
      labels.includes("TransientTransactionError") ||
      labels.includes("UnknownTransactionCommitResult")
    ) {
      return true;
    }
  }

  const name = typeof e?.name === "string" ? e.name : "";
  if (
    /MongoNetwork|MongoConnection|MongoServerSelection|MongoTimeout/i.test(name)
  ) {
    return true;
  }

  const text = `${e?.message ?? ""} ${e?.errmsg ?? ""}`;
  return /write conflict|transaction.*aborted|retryable write/i.test(text);
}

/**
 * ReservationService — oversell-preventing stock holds (Requirement 21).
 *
 * reserve() wraps every order line in ONE MongoDB multi-document transaction
 * (Requirement 21.2): each line performs an atomic conditional
 * findOneAndUpdate on StockLevel whose $expr filter guarantees
 * `onHand - reserved >= qty` at write time (Requirement 21.1), then inserts
 * the matching Reservation document (Requirement 21.3). Any failure aborts
 * the session, rolling back every prior `reserved` increment and leaving no
 * Reservation documents behind.
 *
 * Only after a committed transaction does the service enqueue the delayed
 * release job on the `inventory` queue (Requirement 21.4), so aborted
 * attempts never schedule releases for holds that do not exist.
 *
 * release() (Task 18.2, Requirement 21 side-exit) frees an active hold in one
 * transaction: Reservation status → released, StockLevel.reserved decremented
 * by qty, and an append-only `reservation_release` StockMovement appended.
 * Holds already released / committed / expired are idempotent no-ops.
 *
 * commit() (Task 18.2, Requirement 22) applies the design.md §3 five-step
 * sequence — Reservation status → committed, StockLevel reserved + onHand
 * decremented, a `sale` StockMovement per line, and the Order's
 * `paid → confirmed` transition — inside ONE transaction, retrying
 * transient failures up to three times with exponential backoff. The Order
 * status change is performed inside the transaction via an optimistic-locked
 * findOneAndUpdate ($inc version), preserving Requirement 25.5 semantics;
 * OrderStateService cannot be used here because its executor runs outside
 * the commit session.
 */
@Injectable()
export class ReservationService {
  constructor(
    @InjectModel(Reservation.name)
    private readonly reservationModel: Model<ReservationDocument>,
    @InjectModel(StockLevel.name)
    private readonly stockLevelModel: Model<StockLevelDocument>,
    @InjectModel(StockMovement.name)
    private readonly stockMovementModel: Model<StockMovementDocument>,
    @InjectModel(Store.name)
    private readonly storeModel: Model<StoreDocument>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(AccountingPeriod.name)
    private readonly accountingPeriodModel: Model<any>,
    @InjectQueue(QUEUE_NAMES.INVENTORY)
    private readonly inventoryQueue: Queue,
  ) {}

  /**
   * Reserve stock for every line of an order.
   *
   * @param orderId owning Order's hexadecimal ObjectId string
   * @param lines   per-line (fulfilling storeId, variantId, qty) pairs
   * @param options optional explicit expiry timestamp
   * @returns the created Reservation documents, in line order
   *
   * @throws ConflictException (409 INSUFFICIENT_STOCK) when any line's
   *   availability check fails — the transaction aborts, so nothing from
   *   this call persists.
   */
  async reserve(
    orderId: string,
    lines: ReservationLine[],
    options: ReserveOptions = {},
  ): Promise<ReservationDocument[]> {
    if (!Array.isArray(lines) || lines.length === 0) {
      return [];
    }

    this.assertValidOrderId(orderId);
    for (const line of lines) {
      this.assertValidLine(line);
    }

    const orderIdObjectId = new Types.ObjectId(orderId);
    const expiresAt =
      options.expiresAt ?? new Date(Date.now() + RESERVATION_HOLD_MS);

    const session = await this.stockLevelModel.db.startSession();

    // Populated inside the transaction; only read after it commits.
    const reservations: ReservationDocument[] = [];

    try {
      await session.withTransaction(async () => {
        // countryId for stock-owned documents comes from the fulfilling
        // Store (storeId/countryId index policy, Requirement 38.1). Lookup
        // once per distinct store inside the session.
        const countryByStore = new Map<string, Types.ObjectId>();

        for (const line of lines) {
          let countryId = countryByStore.get(line.storeId);
          if (!countryId) {
            const store = await this.storeModel
              .findById(line.storeId)
              .session(session)
              .exec();
            if (!store) {
              throw new NotFoundException({
                code: ErrorCode.NOT_FOUND,
                message: `Store ${line.storeId} not found`,
              });
            }
            countryId = store.countryId as Types.ObjectId;
            countryByStore.set(line.storeId, countryId);
          }

          const storeId = new Types.ObjectId(line.storeId);
          const variantId = new Types.ObjectId(line.variantId);

          // Preorder bypass: if the variant's StockLevel has preorderEnabled = true,
          // skip the quantity check and create the Reservation without decrementing reserved.
          const stockLevel = await this.stockLevelModel
            .findOne({ storeId, variantId })
            .session(session)
            .exec();

          if (stockLevel?.preorderEnabled === true) {
            // Preorder — create reservation without the oversell guard or reserved increment.
            const [reservation] = await this.reservationModel.create(
              [
                {
                  storeId,
                  countryId,
                  variantId,
                  orderId: orderIdObjectId,
                  qty: line.qty,
                  expiresAt,
                  status: "active" as const,
                  type: "preorder" as const,
                },
              ],
              { session },
            );
            reservations.push(reservation);
            continue;
          }

          // Atomic no-oversell guard (Requirement 21.1): the filter itself
          // asserts availability, so a null result means the predicate
          // failed (or the summary row is missing) and the hold is refused.
          const updated = await this.stockLevelModel.findOneAndUpdate(
            {
              storeId,
              variantId,
              $expr: {
                $gte: [{ $subtract: ["$onHand", "$reserved"] }, line.qty],
              },
            },
            { $inc: { reserved: line.qty } },
            { new: true, session },
          );

          if (!updated) {
            throw new ConflictException({
              code: ErrorCode.INSUFFICIENT_STOCK,
              message:
                `Insufficient stock to reserve ${line.qty} unit(s) of variant ` +
                `${line.variantId} in store ${line.storeId} for order ${orderId}`,
              details: [
                {
                  field: "lines",
                  message: `insufficient available stock for variant ${line.variantId} in store ${line.storeId}`,
                },
              ],
            });
          }

          // Requirement 21.3 — one Reservation document per line, created
          // in the same session so abort removes it with the increments.
          const [reservation] = await this.reservationModel.create(
            [
              {
                storeId,
                countryId,
                variantId,
                orderId: orderIdObjectId,
                qty: line.qty,
                expiresAt,
                status: "active" as const,
              },
            ],
            { session },
          );
          reservations.push(reservation);
        }
      });
    } finally {
      await session.endSession();
    }

    // Requirement 21.4 — delayed release jobs, only for holds that exist.
    // Fire-and-forget: scheduling failures must never surface to callers.
    const delayMs = Math.max(expiresAt.getTime() - Date.now(), 0);
    for (const reservation of reservations) {
      const reservationId = String(reservation._id);
      this.inventoryQueue
        .add(
          RELEASE_RESERVATION_JOB_NAME,
          {
            reservationId,
            orderId,
            expiresAt: expiresAt.toISOString(),
          },
          {
            jobId: `${RELEASE_RESERVATION_JOB_NAME}:${reservationId}`,
            delay: delayMs,
          },
        )
        .catch(() => {
          // Intentionally swallowed — the expiry sweeper (Task 18.3) is
          // the safety net for lost delayed jobs.
        });
    }

    return reservations;
  }

  // ─── Task 18.2 — release() ──────────────────────────────────────────────────

  /**
   * Release a reservation hold (Task 18.2 / Requirement 21 release path).
   *
   * Runs inside ONE MongoDB transaction:
   *   1. Reservation.status → 'released' (conditional on status = 'active'
   *      so concurrent releasers cannot double-release)
   *   2. StockLevel.reserved -= qty
   *   3. append a `reservation_release` StockMovement
   *      (referenceId = the reservation's own _id)
   *
   * Idempotent: when the hold is already released / committed / expired, or
   * a concurrent writer wins the conditional status update, no writes occur
   * and the current document is returned with `released: false`.
   *
   * @throws NotFoundException when the reservation id matches no document.
   */
  async release(reservationId: string): Promise<ReleaseResult> {
    this.assertValidEntityId("reservationId", reservationId);
    const reservationObjectId = new Types.ObjectId(reservationId);

    const session = await this.stockLevelModel.db.startSession();

    try {
      let outcome!: { reservation: ReservationDocument; released: boolean };

      await session.withTransaction(async () => {
        const reservation = await this.reservationModel
          .findOne({ _id: reservationObjectId })
          .session(session)
          .exec();
        if (!reservation) {
          throw new NotFoundException({
            code: ErrorCode.NOT_FOUND,
            message: `Reservation ${reservationId} not found`,
          });
        }

        // Idempotent no-op for holds already settled in any way.
        if (reservation.status !== "active") {
          outcome = { reservation, released: false };
          return;
        }

        // Conditional status flip: null means another writer settled this
        // hold concurrently, so skip the ledger writes entirely.
        const updated = await this.reservationModel.findOneAndUpdate(
          { _id: reservationObjectId, status: "active" },
          { $set: { status: "released" as const } },
          { new: true, session },
        );
        if (!updated) {
          outcome = { reservation, released: false };
          return;
        }

        // Preorder reservations never incremented reserved, so skip the decrement.
        if (reservation.type !== "preorder") {
          await this.stockLevelModel.findOneAndUpdate(
            {
              storeId: reservation.storeId,
              variantId: reservation.variantId,
            },
            { $inc: { reserved: -reservation.qty } },
            { new: true, session },
          );
        }

        // Phase 4: period-close lock before ledger write (Requirement 55.3)
        await assertPeriodOpen(
          this.accountingPeriodModel,
          String(reservation.storeId),
          String(reservation.countryId),
          new Date(),
        );

        await this.stockMovementModel.create(
          [
            {
              storeId: reservation.storeId,
              countryId: reservation.countryId,
              variantId: reservation.variantId,
              type: "reservation_release" as const,
              qty: reservation.qty,
              unitCost: null,
              reference: RELEASE_MOVEMENT_REFERENCE,
              referenceId: String(reservation._id),
              notes: null,
              createdAt: new Date(),
            },
          ],
          { session },
        );

        outcome = { reservation: updated, released: true };
      });

      return outcome;
    } finally {
      await session.endSession();
    }
  }

  // ─── Task 18.2 — commit() ───────────────────────────────────────────────────

  /**
   * Commit reserved stock after a verified payment (Requirements 22.1–22.3).
   *
   * Applies the design.md §3 five-step sequence inside ONE transaction:
   *   1. Reservation.status → 'committed' (conditional on status = 'active'
   *      so retries / concurrent webhook deliveries never double-decrement)
   *   2+3. StockLevel $inc { reserved: -qty, onHand: -qty }
   *   4. append one 'sale' StockMovement per committed reservation line
   *   5. Order paid → confirmed via an optimistic-locked findOneAndUpdate
   *      ({ _id, status: 'paid' }, { $set, $inc: { version: 1 } })
   *
   * Idempotent: when the Order is already 'confirmed' (a re-delivered
   * webhook, for example) and no holds remain active, the call returns the
   * current state without writes. Holds already 'committed' are skipped —
   * their stock was decremented by the earlier run.
   *
   * Transient transaction failures are retried up to `maxAttempts`
   * (default 3) with exponential backoff; business errors propagate
   * immediately so the BullMQ worker surfaces them (removeOnFail: false).
   *
   * @throws NotFoundException  unknown orderId
   * @throws BadRequestException  Order status cannot legally reach 'confirmed'
   *                              (HTTP 400 with allowed next states)
   * @throws ConflictException   optimistic-lock mismatch on the Order update
   *                              (HTTP 409 ORDER_VERSION_CONFLICT)
   */
  async commit(
    orderId: string,
    options: CommitOptions = {},
  ): Promise<CommitResult> {
    this.assertValidEntityId("orderId", orderId);
    const orderIdObjectId = new Types.ObjectId(orderId);

    const maxAttempts = options.maxAttempts ?? COMMIT_MAX_ATTEMPTS;
    const backoffBaseMs = options.backoffBaseMs ?? COMMIT_BACKOFF_BASE_MS;
    const sleep =
      options.sleep ??
      ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

    let lastError: unknown;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        return await this.runCommitTransaction(orderIdObjectId);
      } catch (err) {
        lastError = err;
        if (!isTransientTransactionError(err) || attempt === maxAttempts - 1) {
          throw err;
        }
        await sleep(backoffBaseMs * 2 ** attempt);
      }
    }
    // Unreachable when maxAttempts >= 1; kept for exhaustiveness under
    // strict control-flow analysis.
    throw lastError;
  }

  /** Single attempt of the five-step commit transaction (design.md §3). */
  private async runCommitTransaction(
    orderIdObjectId: Types.ObjectId,
  ): Promise<CommitResult> {
    const session = await this.stockLevelModel.db.startSession();

    try {
      let outcome!: CommitResult;

      await session.withTransaction(async () => {
        const order = await this.orderModel
          .findOne({ _id: orderIdObjectId })
          .session(session)
          .exec();
        if (!order) {
          throw new NotFoundException({
            code: ErrorCode.NOT_FOUND,
            message: `Order ${String(orderIdObjectId)} not found`,
          });
        }

        // Idempotent re-entry: a previously confirmed order leaves nothing
        // to commit (its holds are already 'committed').
        if ((order.status as OrderStatus) === "confirmed") {
          outcome = {
            orderStatus: order.status as OrderStatus,
            committed: [],
          };
          return;
        }

        // Requirement 22.3 — only paid → confirmed is legal here; invalid
        // targets surface the allowed next-state list (Requirement 25.3).
        OrderStateMachine.assertCanTransition(
          order.status as OrderStatus,
          "confirmed",
        );

        const activeReservations = (await this.reservationModel
          .find({ orderId: orderIdObjectId, status: "active" })
          .session(session)
          .exec()) as ReservationDocument[];

        const committed: ReservationDocument[] = [];

        for (const reservation of activeReservations) {
          // Step 1 — conditional commit; null means a concurrent writer
          // already settled this hold, so its stock changes are skipped.
          const updated = await this.reservationModel.findOneAndUpdate(
            {
              _id: (reservation as { _id: Types.ObjectId })._id,
              status: "active",
            },
            { $set: { status: "committed" as const } },
            { new: true, session },
          );
          if (!updated) continue;

          // Steps 2 + 3 — decrement onHand always; skip reserved for preorder
          // (preorder reservations never incremented reserved, so no matching decrement).
          await this.stockLevelModel.findOneAndUpdate(
            {
              storeId: reservation.storeId,
              variantId: reservation.variantId,
            },
            reservation.type === "preorder"
              ? { $inc: { onHand: -reservation.qty } }
              : {
                  $inc: {
                    reserved: -reservation.qty,
                    onHand: -reservation.qty,
                  },
                },
            { new: true, session },
          );

          // Step 4 — append-only 'sale' ledger entry for this line.
          // Phase 4: period-close lock before ledger write (Requirement 55.3)
          await assertPeriodOpen(
            this.accountingPeriodModel,
            String(reservation.storeId),
            String(reservation.countryId),
            new Date(),
          );
          await this.stockMovementModel.create(
            [
              {
                storeId: reservation.storeId,
                countryId: reservation.countryId,
                variantId: reservation.variantId,
                type: "sale" as const,
                qty: reservation.qty,
                unitCost: null,
                reference: SALE_MOVEMENT_REFERENCE,
                referenceId: String(reservation.orderId),
                notes: null,
                createdAt: new Date(),
              },
            ],
            { session },
          );

          committed.push(updated);
        }

        // Step 5 — Order paid → confirmed, optimistic-locked inside the
        // same transaction (Requirements 22.1, 25.5). A null match cannot
        // mean "already confirmed" (handled above); it means a concurrent
        // status/version change, surfaced as HTTP 409.
        const updatedOrder = await this.orderModel.findOneAndUpdate(
          { _id: orderIdObjectId, status: "paid" },
          {
            $set: { status: "confirmed" as OrderStatus },
            $inc: { version: 1 },
          },
          { new: true, session },
        );
        if (!updatedOrder) {
          throw new ConflictException({
            code: ErrorCode.ORDER_VERSION_CONFLICT,
            message:
              `Order ${String(orderIdObjectId)} was modified concurrently; ` +
              "the paid → confirmed transition no longer applies. Reload and retry.",
          });
        }

        outcome = {
          orderStatus: updatedOrder.status as OrderStatus,
          committed,
        };
      });

      return outcome;
    } finally {
      await session.endSession();
    }
  }

  // ─── Task 21.3 — releaseAllForOrder() ──────────────────────────────────────

  /**
   * Release all active reservations for a given order (Task 21.3).
   *
   * Used by OrdersService.cancelOrder() to free held stock when a customer
   * cancels a pending_payment order. Each hold is released via the standard
   * release() path so ledger movements are created correctly and idempotency
   * is preserved. Release failures per-line are silently swallowed so a
   * single stuck reservation cannot block the cancellation.
   */
  async releaseAllForOrder(orderId: string): Promise<void> {
    this.assertValidEntityId("orderId", orderId);
    const reservations = await this.reservationModel
      .find({ orderId: new Types.ObjectId(orderId), status: "active" })
      .exec();
    for (const r of reservations) {
      await this.release(String(r._id)).catch(() => {
        // Intentionally swallowed — idempotent; a stuck hold is not a
        // reason to fail the cancellation. The expiry sweeper will clean it.
      });
    }
  }

  // ─── Input guards ──────────────────────────────────────────────────────────

  private assertValidEntityId(field: string, value: string): void {
    if (typeof value !== "string" || !Types.ObjectId.isValid(value)) {
      throw new BadRequestException({
        code: ErrorCode.INVALID_AMOUNT,
        message: `'${String(value)}' is not a valid ${field}`,
        details: [{ field, message: "must be an ObjectId string" }],
      });
    }
  }

  private assertValidOrderId(orderId: string): void {
    if (typeof orderId !== "string" || !Types.ObjectId.isValid(orderId)) {
      throw new BadRequestException({
        code: ErrorCode.INVALID_AMOUNT,
        message: `'${String(orderId)}' is not a valid order id`,
        details: [{ field: "orderId", message: "must be an ObjectId string" }],
      });
    }
  }

  private assertValidLine(line: ReservationLine): void {
    if (
      typeof line.storeId !== "string" ||
      !Types.ObjectId.isValid(line.storeId)
    ) {
      throw new BadRequestException({
        code: ErrorCode.INVALID_AMOUNT,
        message: `'${String(line.storeId)}' is not a valid store id`,
        details: [
          { field: "lines", message: "storeId must be an ObjectId string" },
        ],
      });
    }
    if (
      typeof line.variantId !== "string" ||
      !Types.ObjectId.isValid(line.variantId)
    ) {
      throw new BadRequestException({
        code: ErrorCode.INVALID_AMOUNT,
        message: `'${String(line.variantId)}' is not a valid variant id`,
        details: [
          { field: "lines", message: "variantId must be an ObjectId string" },
        ],
      });
    }
    if (!Number.isInteger(line.qty) || line.qty < 1) {
      throw new BadRequestException({
        code: ErrorCode.INVALID_AMOUNT,
        message: `Reservation quantity must be a positive integer; received ${String(line.qty)}`,
        details: [
          {
            field: "lines",
            message: "qty must be a positive integer (>= 1)",
          },
        ],
      });
    }
  }
}
