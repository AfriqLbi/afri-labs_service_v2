import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  ORDER_STATUS_VALUES,
  Order,
  OrderDocument,
  OrderStatus,
} from "./schemas/order.schema";
import { ErrorCode } from "../../shared/types/error-codes";

/**
 * Canonical Order status transition table (Requirements 25.1, 25.2).
 *
 * Encoded exactly from design.md § Order State Machine:
 *
 *   pending_payment → paid
 *   paid → confirmed
 *   confirmed → in_production
 *   in_production → ready
 *   ready → packed
 *   packed → shipped
 *   shipped → delivered
 *   delivered → completed
 *
 *   Side-exit transitions:
 *   pending_payment → cancelled | expired
 *   confirmed / in_production / ready / packed / delivered / completed
 *     → refund_requested
 *   refund_requested → refunded | partially_refunded
 *   delivered / completed → returned
 *
 * Terminal statuses (cancelled, expired, refunded, partially_refunded,
 * returned) have empty allowed sets. Every status in ORDER_STATUS_VALUES has
 * an explicit key so the table is total over the 15-value status enum and
 * exhaustive truth-table tests can iterate it without special cases.
 */
export const ORDER_TRANSITIONS: Readonly<
  Record<OrderStatus, readonly OrderStatus[]>
> = {
  pending_payment: ["paid", "cancelled", "expired"],
  paid: ["confirmed"],
  confirmed: ["in_production", "refund_requested"],
  in_production: ["ready", "refund_requested"],
  ready: ["packed", "refund_requested"],
  packed: ["shipped", "refund_requested"],
  shipped: ["delivered"],
  delivered: ["completed", "returned", "refund_requested"],
  completed: ["returned", "refund_requested"],
  refund_requested: ["refunded", "partially_refunded"],
  cancelled: [],
  expired: [],
  refunded: [],
  partially_refunded: [],
  returned: [],
};

/**
 * OrderStateMachine — pure transition-rule engine (Requirements 25.1–25.3).
 *
 * Holds no state and performs no I/O; the optimistic-locked executor lives
 * in OrderStateService below. Both are exported from OrdersModule for use by
 * OrdersService and PaymentsModule's webhook processor (Tasks 21+ / 23).
 */
export class OrderStateMachine {
  /** Canonical transition map — mirrors design.md exactly. */
  static readonly TRANSITIONS = ORDER_TRANSITIONS;

  static isOrderStatus(value: unknown): value is OrderStatus {
    return (
      typeof value === "string" &&
      (ORDER_STATUS_VALUES as readonly string[]).includes(value)
    );
  }

  /** Allowed next statuses for a current status; empty array when terminal. */
  static allowedTransitions(from: OrderStatus): OrderStatus[] {
    return [...(ORDER_TRANSITIONS[from] ?? [])];
  }

  static canTransition(from: OrderStatus, to: OrderStatus): boolean {
    return (ORDER_TRANSITIONS[from] ?? []).includes(to);
  }

  /**
   * Assert that `from → to` is a legal transition; otherwise throw an
   * HTTP 400 BadRequestException whose message and details list the
   * allowed next states for the current status (Requirement 25.3).
   */
  static assertCanTransition(from: OrderStatus, to: OrderStatus): void {
    if (OrderStateMachine.canTransition(from, to)) return;

    const allowed = OrderStateMachine.allowedTransitions(from);
    const allowedText =
      allowed.length > 0 ? allowed.join(", ") : "none (terminal status)";
    throw new BadRequestException({
      code: ErrorCode.ORDER_TRANSITION_INVALID,
      message: `Cannot transition order from '${from}' to '${to}'. Allowed next states: ${allowedText}`,
      details: [
        {
          field: "status",
          message: `allowed next states from '${from}': ${allowedText}`,
        },
      ],
    });
  }
}

/**
 * OrderStateService — optimistic-locked status-transition executor
 * (Requirements 25.3, 25.5 / Properties 29, 30).
 *
 * Validates the requested transition against OrderStateMachine, then applies
 * it via a single atomic `findOneAndUpdate({ _id, version }, { $set, $inc })`.
 * A null result means the version filter matched no document (concurrent
 * modification or unknown id) and surfaces as HTTP 409
 * ORDER_VERSION_CONFLICT.
 *
 * Audit emission for action `order_status_changed` (Requirement 25.4) is the
 * caller's responsibility — OrdersService wraps transition() and enqueues the
 * audit job alongside its own state changes.
 */
@Injectable()
export class OrderStateService {
  constructor(
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
  ) {}

  /**
   * Transition an Order's status under optimistic locking.
   *
   * @param orderId        hexadecimal ObjectId string of the Order
   * @param expectedVersion caller's view of the Order `version` field
   * @param to             target status
   * @returns the updated Order document (status set, version incremented)
   */
  async transition(
    orderId: string,
    expectedVersion: number,
    to: OrderStatus,
  ): Promise<OrderDocument> {
    if (!OrderStateMachine.isOrderStatus(to)) {
      throw new BadRequestException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `'${String(to)}' is not a valid order status`,
        details: [{ field: "status", message: "unknown target status" }],
      });
    }

    const order = await this.orderModel
      .findOne({ _id: new Types.ObjectId(orderId) })
      .exec();
    if (!order) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Order ${orderId} not found`,
      });
    }

    OrderStateMachine.assertCanTransition(order.status as OrderStatus, to);

    const updated = await this.orderModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(orderId), version: expectedVersion },
        { $set: { status: to }, $inc: { version: 1 } },
        { new: true },
      )
      .exec();

    if (!updated) {
      // Version filter matched nothing: the document was concurrently
      // modified (or removed) between the read and this atomic update.
      throw new ConflictException({
        code: ErrorCode.ORDER_VERSION_CONFLICT,
        message:
          `Order ${orderId} was modified concurrently; expected version ${expectedVersion} no longer matches. ` +
          "Reload the order and retry the transition.",
      });
    }

    return updated;
  }
}
