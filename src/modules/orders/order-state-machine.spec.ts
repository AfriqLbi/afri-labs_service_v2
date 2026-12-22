import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { Model, Types } from "mongoose";
import type { OrderDocument } from "./schemas/order.schema";
import {
  ORDER_TRANSITIONS,
  OrderStateMachine,
  OrderStateService,
} from "./order-state-machine";
import { ORDER_STATUS_VALUES } from "./schemas/order.schema";
import { ErrorCode } from "../../shared/types/error-codes";

/**
 * Unit tests for OrderStateMachine / OrderStateService
 * (Requirements 25.1, 25.2, 25.3, 25.5).
 *
 * The Order Model is fully mocked — the transition-rule truth table is
 * asserted exhaustively over the 15×15 status grid against the encoded
 * TRANSITIONS map, and the optimistic-lock executor is asserted on its
 * `findOneAndUpdate({ _id, version }, { $set, $inc }, { new: true })`
 * invocation contract, its 400 invalid-transition error shape (allowed next
 * states listed), and its 409 ORDER_VERSION_CONFLICT behaviour on stale
 * versions.
 */

const ORDER_ID = "65f1a2b3c4d5e6f7a8b9c0d1";

function makeOrderDoc(status: string, version = 3): Record<string, unknown> {
  return { _id: new Types.ObjectId(ORDER_ID), status, version };
}

function makeModel(
  current: Record<string, unknown> | null,
  updateResult: Record<string, unknown> | null,
): { model: unknown; findOne: jest.Mock; findOneAndUpdate: jest.Mock } {
  // Mongoose chainable-query mocks: the service calls .exec() on the query
  // object returned by findOne / findOneAndUpdate.
  const findOne = jest
    .fn()
    .mockReturnValue({ exec: jest.fn().mockResolvedValue(current) });
  const findOneAndUpdate = jest
    .fn()
    .mockReturnValue({ exec: jest.fn().mockResolvedValue(updateResult) });
  const model = { findOne, findOneAndUpdate };
  return { model, findOne, findOneAndUpdate };
}

// ─── Requirement 25.1 / 25.2: transition table ───────────────────────────────

describe("OrderStateMachine — canonical transition table", () => {
  it("encodes the design.md forward chain transitions (Requirement 25.1)", () => {
    expect(OrderStateMachine.canTransition("pending_payment", "paid")).toBe(
      true,
    );
    expect(OrderStateMachine.canTransition("paid", "confirmed")).toBe(true);
    expect(OrderStateMachine.canTransition("confirmed", "in_production")).toBe(
      true,
    );
    expect(OrderStateMachine.canTransition("in_production", "ready")).toBe(
      true,
    );
    expect(OrderStateMachine.canTransition("ready", "packed")).toBe(true);
    expect(OrderStateMachine.canTransition("packed", "shipped")).toBe(true);
    expect(OrderStateMachine.canTransition("shipped", "delivered")).toBe(true);
    expect(OrderStateMachine.canTransition("delivered", "completed")).toBe(
      true,
    );
  });

  it("encodes the side-exit transitions (Requirement 25.2)", () => {
    expect(
      OrderStateMachine.canTransition("pending_payment", "cancelled"),
    ).toBe(true);
    expect(OrderStateMachine.canTransition("pending_payment", "expired")).toBe(
      true,
    );
    expect(
      OrderStateMachine.canTransition("confirmed", "refund_requested"),
    ).toBe(true);
    expect(
      OrderStateMachine.canTransition("in_production", "refund_requested"),
    ).toBe(true);
    expect(OrderStateMachine.canTransition("ready", "refund_requested")).toBe(
      true,
    );
    expect(OrderStateMachine.canTransition("packed", "refund_requested")).toBe(
      true,
    );
    expect(
      OrderStateMachine.canTransition("delivered", "refund_requested"),
    ).toBe(true);
    expect(
      OrderStateMachine.canTransition("completed", "refund_requested"),
    ).toBe(true);
    expect(
      OrderStateMachine.canTransition("refund_requested", "refunded"),
    ).toBe(true);
    expect(
      OrderStateMachine.canTransition("refund_requested", "partially_refunded"),
    ).toBe(true);
    expect(OrderStateMachine.canTransition("delivered", "returned")).toBe(true);
    expect(OrderStateMachine.canTransition("completed", "returned")).toBe(true);
  });

  it("marks terminal statuses as having no outgoing transitions", () => {
    for (const terminal of [
      "cancelled",
      "expired",
      "refunded",
      "partially_refunded",
      "returned",
    ] as const) {
      expect(OrderStateMachine.allowedTransitions(terminal)).toEqual([]);
      expect(
        ORDER_STATUS_VALUES.some(
          (status) =>
            OrderStateMachine.canTransition(terminal, status) === true,
        ),
      ).toBe(false);
    }
  });

  it("exhaustively matches canTransition against the encoded map over the full 15×15 grid", () => {
    // Property-style exhaustive truth table: for every (from, to) pair of
    // known statuses, canTransition must equal membership in TRANSITIONS.
    for (const from of ORDER_STATUS_VALUES) {
      for (const to of ORDER_STATUS_VALUES) {
        const expected = ORDER_TRANSITIONS[from].includes(to);
        const actual = OrderStateMachine.canTransition(from, to);
        if (actual !== expected) {
          throw new Error(
            `Mismatch for ${from} → ${to}: canTransition=${actual}, map=${expected}`,
          );
        }
      }
    }
  });

  it("keeps TRANSITIONS total over ORDER_STATUS_VALUES with no extra keys", () => {
    expect(Object.keys(ORDER_TRANSITIONS).sort()).toEqual(
      [...ORDER_STATUS_VALUES].sort(),
    );
    for (const status of ORDER_STATUS_VALUES) {
      expect(Array.isArray(ORDER_TRANSITIONS[status])).toBe(true);
    }
  });

  it("allowedTransitions returns the encoded set contents", () => {
    expect(OrderStateMachine.allowedTransitions("pending_payment")).toEqual([
      "paid",
      "cancelled",
      "expired",
    ]);
    expect(OrderStateMachine.allowedTransitions("refund_requested")).toEqual([
      "refunded",
      "partially_refunded",
    ]);
    expect(OrderStateMachine.allowedTransitions("delivered")).toEqual([
      "completed",
      "returned",
      "refund_requested",
    ]);
  });

  it("allowedTransitions returns a defensive copy — mutating it cannot alter the map", () => {
    const copy = OrderStateMachine.allowedTransitions("pending_payment");
    copy.push("shipped" as never);
    expect(OrderStateMachine.allowedTransitions("pending_payment")).toEqual([
      "paid",
      "cancelled",
      "expired",
    ]);
  });

  it("rejects out-of-chain pairs such as pending_payment → shipped", () => {
    expect(OrderStateMachine.canTransition("pending_payment", "shipped")).toBe(
      false,
    );
    expect(OrderStateMachine.canTransition("paid", "cancelled")).toBe(false);
    expect(OrderStateMachine.canTransition("shipped", "returned")).toBe(false);
  });

  it("isOrderStatus recognises every known status and rejects unknown strings", () => {
    for (const status of ORDER_STATUS_VALUES) {
      expect(OrderStateMachine.isOrderStatus(status)).toBe(true);
    }
    expect(OrderStateMachine.isOrderStatus("flying")).toBe(false);
    expect(OrderStateMachine.isOrderStatus(undefined)).toBe(false);
  });
});

// ─── Requirement 25.3: invalid transition → HTTP 400 listing allowed states ─

describe("OrderStateMachine.assertCanTransition — 400 error shape", () => {
  it("throws BadRequestException for an invalid transition", () => {
    expect(() =>
      OrderStateMachine.assertCanTransition("pending_payment", "shipped"),
    ).toThrow(BadRequestException);
  });

  it("carries ORDER_TRANSITION_INVALID and lists allowed next states in the message", () => {
    try {
      OrderStateMachine.assertCanTransition("confirmed", "shipped");
      throw new Error("expected assertCanTransition to throw");
    } catch (err) {
      const ex = err as BadRequestException;
      expect(ex).toBeInstanceOf(BadRequestException);
      expect(ex.getStatus()).toBe(400);
      const response = ex.getResponse() as Record<string, unknown>;
      expect(response["code"]).toBe(ErrorCode.ORDER_TRANSITION_INVALID);
      const message = String(response["message"]);
      expect(message).toContain("in_production");
      expect(message).toContain("refund_requested");
      expect(message).toContain("'confirmed'");
      expect(message).toContain("'shipped'");
    }
  });

  it("reports terminal statuses as having no allowed next states", () => {
    try {
      OrderStateMachine.assertCanTransition("cancelled", "paid");
      throw new Error("expected assertCanTransition to throw");
    } catch (err) {
      const response = (err as BadRequestException).getResponse() as Record<
        string,
        unknown
      >;
      expect(String(response["message"])).toMatch(/none \(terminal status\)/);
    }
  });

  it("does not throw for valid transitions", () => {
    expect(() =>
      OrderStateMachine.assertCanTransition("pending_payment", "paid"),
    ).not.toThrow();
  });
});

// ─── Requirement 25.5 / Property 30: optimistic-locked executor ───────────────

describe("OrderStateService — optimistic-locked transition executor", () => {
  it("applies a valid transition via findOneAndUpdate({ _id, version }, $set/$inc, { new: true })", async () => {
    const updatedDoc = makeOrderDoc("paid", 4);
    const { model, findOne, findOneAndUpdate } = makeModel(
      makeOrderDoc("pending_payment", 3),
      updatedDoc,
    );
    const service = new OrderStateService(
      model as unknown as Model<OrderDocument>,
    );

    const result = await service.transition(ORDER_ID, 3, "paid");

    expect(result).toBe(updatedDoc);
    expect(findOne).toHaveBeenCalledTimes(1);
    const readFilter = findOne.mock.calls[0][0] as Record<string, unknown>;
    expect(String(readFilter["_id"])).toBe(ORDER_ID);

    expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter, update, options] = findOneAndUpdate.mock.calls[0];
    expect(String(filter["_id"])).toBe(ORDER_ID);
    expect(filter["version"]).toBe(3);
    expect(filter).not.toHaveProperty("upsert");
    expect(update).toEqual({ $set: { status: "paid" }, $inc: { version: 1 } });
    expect(options).toEqual({ new: true });
  });

  it("rejects an invalid target status before touching the model (HTTP 400)", async () => {
    const { model, findOne, findOneAndUpdate } = makeModel(
      makeOrderDoc("pending_payment", 3),
      makeOrderDoc("shipped", 4),
    );
    const service = new OrderStateService(
      model as unknown as Model<OrderDocument>,
    );

    await expect(
      service.transition(ORDER_ID, 3, "teleported" as never),
    ).rejects.toThrow(BadRequestException);

    expect(findOne).not.toHaveBeenCalled();
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("rejects a transition outside the allowed set with ORDER_TRANSITION_INVALID and lists allowed states", async () => {
    const { model, findOneAndUpdate } = makeModel(
      makeOrderDoc("pending_payment", 3),
      null,
    );
    const service = new OrderStateService(
      model as unknown as Model<OrderDocument>,
    );

    try {
      await service.transition(ORDER_ID, 3, "shipped");
      throw new Error("expected transition to throw");
    } catch (err) {
      const ex = err as BadRequestException;
      expect(ex).toBeInstanceOf(BadRequestException);
      expect(ex.getStatus()).toBe(400);
      const response = ex.getResponse() as Record<string, unknown>;
      expect(response["code"]).toBe(ErrorCode.ORDER_TRANSITION_INVALID);
      expect(String(response["message"])).toContain("paid");
      expect(String(response["message"])).toContain("cancelled");
      expect(String(response["message"])).toContain("expired");
    }

    // No write attempted for a rule-invalid transition.
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("throws NotFoundException when the order does not exist", async () => {
    const { model } = makeModel(null, null);
    const service = new OrderStateService(
      model as unknown as Model<OrderDocument>,
    );

    await expect(service.transition(ORDER_ID, 3, "paid")).rejects.toThrow(
      NotFoundException,
    );
  });

  it("throws ConflictException with ORDER_VERSION_CONFLICT when the version filter matches nothing (stale update)", async () => {
    const { model, findOneAndUpdate } = makeModel(
      makeOrderDoc("pending_payment", 7), // current version moved past 3
      null, // optimistic-locked update matched zero documents
    );
    const service = new OrderStateService(
      model as unknown as Model<OrderDocument>,
    );

    try {
      await service.transition(ORDER_ID, 3, "paid");
      throw new Error("expected transition to throw");
    } catch (err) {
      const ex = err as ConflictException;
      expect(ex).toBeInstanceOf(ConflictException);
      expect(ex.getStatus()).toBe(409);
      const response = ex.getResponse() as Record<string, unknown>;
      expect(response["code"]).toBe(ErrorCode.ORDER_VERSION_CONFLICT);
      expect(String(response["message"])).toContain(String(3));
    }

    // Exactly one optimistic-locked write was attempted with the stale version.
    expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter] = findOneAndUpdate.mock.calls[0];
    expect(filter["version"]).toBe(3);
  });
});
