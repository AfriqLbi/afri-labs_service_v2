import {
  BadRequestException,
  ConflictException,
} from "@nestjs/common";
import fc from "fast-check";
import { Model, Types } from "mongoose";
import type { OrderDocument, OrderStatus } from "./schemas/order.schema";
import { ORDER_STATUS_VALUES } from "./schemas/order.schema";
import {
  ORDER_TRANSITIONS,
  OrderStateMachine,
  OrderStateService,
} from "./order-state-machine";
import { ErrorCode } from "../../shared/types/error-codes";

/**
 * Property-Based Tests: Order State Machine (Task 20.4)
 *
 * Property 29: Invalid Order Status Transitions Are Rejected
 * Property 30: Optimistic Locking Prevents Lost Updates on Orders
 *
 * Validates: Requirements 25.3, 25.5
 *
 * The Order Model is fully mocked with chainable query objects (exactly as in
 * order-state-machine.spec.ts) so every property is deterministic and
 * self-contained: no database, no timers, no network.
 */

// ─── Generators ──────────────────────────────────────────────────────────────

const statusArb = fc.constantFrom(...ORDER_STATUS_VALUES);

/** Arbitrary (from, to) status pair restricted to legal transitions. */
const validPairArb = fc
  .record({ from: statusArb, to: statusArb })
  .filter((pair) =>
    ORDER_TRANSITIONS[pair.from as OrderStatus].includes(pair.to as OrderStatus),
  );

/** Arbitrary (from, to) status pair restricted to ILLEGAL transitions. */
const invalidPairArb = fc
  .record({ from: statusArb, to: statusArb })
  .filter(
    (pair) =>
      !ORDER_TRANSITIONS[pair.from as OrderStatus].includes(
        pair.to as OrderStatus,
      ),
  );

/** Arbitrary 24-character lowercase hex ObjectId string. */
const orderIdArb = fc
  .array(fc.constantFrom(..."0123456789abcdef".split("")), {
    minLength: 24,
    maxLength: 24,
  })
  .map((digits) => digits.join(""));

/** Arbitrary non-negative optimistic-lock version. */
const versionArb = fc.integer({ min: 0, max: 1_000_000 });

// ─── Mocked model helpers ────────────────────────────────────────────────────

function makeOrderDoc(
  orderId: string,
  status: OrderStatus,
  version: number,
): Record<string, unknown> {
  return { _id: new Types.ObjectId(orderId), status, version };
}

interface ModelMocks {
  model: unknown;
  findOne: jest.Mock;
  findOneAndUpdate: jest.Mock;
}

function makeModel(
  current: Record<string, unknown> | null,
  updateResult: Record<string, unknown> | null,
): ModelMocks {
  const findOne = jest
    .fn()
    .mockReturnValue({ exec: jest.fn().mockResolvedValue(current) });
  const findOneAndUpdate = jest
    .fn()
    .mockReturnValue({ exec: jest.fn().mockResolvedValue(updateResult) });
  const model = { findOne, findOneAndUpdate };
  return { model, findOne, findOneAndUpdate };
}

function makeService(mocks: ModelMocks): OrderStateService {
  return new OrderStateService(mocks.model as unknown as Model<OrderDocument>);
}

// ─── Property 29: Invalid Order Status Transitions Are Rejected ───────────────

describe("Property 29: Invalid Order Status Transitions Are Rejected", () => {
  it("property: canTransition(from, to) equals map membership for arbitrary status pairs", () => {
    fc.assert(
      fc.property(statusArb, statusArb, (from, to) => {
        const expected = ORDER_TRANSITIONS[from].includes(to);
        expect(OrderStateMachine.canTransition(from, to)).toBe(expected);
      }),
    );
  });

  it("property: assertCanTransition never throws for arbitrary legal pairs", () => {
    fc.assert(
      fc.property(validPairArb, ({ from, to }) => {
        expect(() => OrderStateMachine.assertCanTransition(from, to)).not.toThrow();
      }),
    );
  });

  it("property: assertCanTransition throws HTTP 400 ORDER_TRANSITION_INVALID for arbitrary illegal pairs, listing both statuses and exactly the allowed next states", () => {
    fc.assert(
      fc.property(invalidPairArb, ({ from, to }) => {
        let thrown: unknown = null;
        try {
          OrderStateMachine.assertCanTransition(from, to);
        } catch (err) {
          thrown = err;
        }

        expect(thrown).toBeInstanceOf(BadRequestException);
        const ex = thrown as BadRequestException;
        expect(ex.getStatus()).toBe(400);

        const response = ex.getResponse() as Record<string, unknown>;
        expect(response["code"]).toBe(ErrorCode.ORDER_TRANSITION_INVALID);

        const message = String(response["message"]);
        // Both the current and the rejected target status are named.
        expect(message).toContain(`'${String(from)}'`);
        expect(message).toContain(`'${String(to)}'`);

        // The allowed next statuses are listed exactly as encoded.
        const allowed = ORDER_TRANSITIONS[from];
        const allowedText =
          allowed.length > 0 ? allowed.join(", ") : "none (terminal status)";
        expect(message.endsWith(`Allowed next states: ${allowedText}`)).toBe(true);

        // Every encoded allowed status is mentioned; terminal statuses are
        // explicitly reported as having no exit.
        for (const allowedStatus of allowed) {
          expect(message).toContain(allowedStatus);
        }
        if (allowed.length === 0) {
          expect(message).toMatch(/none \(terminal status\)/);
        }

        // Per-field detail entry carries the allowed-set wording.
        const details = response["details"] as Array<
          Record<string, unknown>
        >;
        expect(Array.isArray(details)).toBe(true);
        expect(details.length).toBeGreaterThan(0);
        expect(String(details[0]["field"])).toBe("status");
        expect(String(details[0]["message"])).toContain(allowedText);
      }),
    );
  });

  it("property: allowedTransitions(from) is a duplicate-free subset of ORDER_STATUS_VALUES equal to the encoded set", () => {
    fc.assert(
      fc.property(statusArb, (from) => {
        const allowed = OrderStateMachine.allowedTransitions(from);
        const known = ORDER_STATUS_VALUES as readonly string[];

        // Subset of the known status universe.
        for (const status of allowed) {
          expect(known.includes(status)).toBe(true);
        }
        // No duplicates.
        expect(new Set(allowed).size).toBe(allowed.length);
        // Contents equal the encoded transition set (order preserved).
        expect(allowed).toEqual([...ORDER_TRANSITIONS[from]]);
      }),
    );
  });
});

// ─── Property 30: Optimistic Locking Prevents Lost Updates on Orders ───────────

describe("Property 30: Optimistic Locking Prevents Lost Updates on Orders", () => {
  it("property: a legal transition performs exactly one optimistic-locked write with the required invocation contract and propagates the updated document", async () => {
    await fc.assert(
      fc.asyncProperty(
        orderIdArb,
        versionArb,
        validPairArb,
        async (orderId, expectedVersion, { from, to }) => {
          const updatedDoc = makeOrderDoc(
            orderId,
            to as OrderStatus,
            expectedVersion + 1,
          );
          const mocks = makeModel(
            makeOrderDoc(orderId, from as OrderStatus, expectedVersion),
            updatedDoc,
          );
          const service = makeService(mocks);

          const result = await service.transition(
            orderId,
            expectedVersion,
            to as OrderStatus,
          );

          // The updated document is propagated untouched.
          expect(result).toBe(updatedDoc);

          // Exactly one pre-read and one locked write.
          expect(mocks.findOneAndUpdate).toHaveBeenCalledTimes(1);

          const [filter, update, options] =
            mocks.findOneAndUpdate.mock.calls[0] as [
              Record<string, unknown>,
              Record<string, unknown>,
              Record<string, unknown>,
            ];
          // Optimistic-lock filter: _id + expected version, no upsert escape hatch.
          expect(String(filter["_id"])).toBe(orderId);
          expect(filter["version"]).toBe(expectedVersion);
          expect(filter).not.toHaveProperty("upsert");
          // Update: status set atomically with a version increment.
          expect(update).toEqual({
            $set: { status: to },
            $inc: { version: 1 },
          });
          // The written status is the requested target.
          expect((update["$set"] as Record<string, unknown>)["status"]).toBe(to);
          // The caller receives the post-update document.
          expect(options).toEqual({ new: true });
        },
      ),
    );
  });

  it("property: a stale version yields HTTP 409 ORDER_VERSION_CONFLICT with exactly one locked write attempted against that version", async () => {
    await fc.assert(
      fc.asyncProperty(
        orderIdArb,
        versionArb,
        validPairArb,
        async (orderId, expectedVersion, { from, to }) => {
          // Concurrent writer already moved the document's version past the
          // caller's expectation; the locked update therefore matches nothing.
          const mocks = makeModel(
            makeOrderDoc(orderId, from as OrderStatus, expectedVersion + 1),
            null,
          );
          const service = makeService(mocks);

          let thrown: unknown = null;
          try {
            await service.transition(orderId, expectedVersion, to as OrderStatus);
          } catch (err) {
            thrown = err;
          }

          expect(thrown).toBeInstanceOf(ConflictException);
          const ex = thrown as ConflictException;
          expect(ex.getStatus()).toBe(409);
          const response = ex.getResponse() as Record<string, unknown>;
          expect(response["code"]).toBe(ErrorCode.ORDER_VERSION_CONFLICT);
          expect(String(response["message"])).toContain(
            String(expectedVersion),
          );

          // Exactly one optimistic-locked write was attempted, and it carried
          // the stale version in its filter.
          expect(mocks.findOneAndUpdate).toHaveBeenCalledTimes(1);
          const [filter] = mocks.findOneAndUpdate.mock.calls[0] as [
            Record<string, unknown>,
          ];
          expect(String(filter["_id"])).toBe(orderId);
          expect(filter["version"]).toBe(expectedVersion);
        },
      ),
    );
  });

  it("property: an illegal transition never issues any write — no lost-update window exists for rejected pairs", async () => {
    await fc.assert(
      fc.asyncProperty(
        orderIdArb,
        versionArb,
        invalidPairArb,
        async (orderId, expectedVersion, { from, to }) => {
          // Even if the mocked model would happily "apply" the write, the
          // state machine must reject before any database mutation occurs.
          const mocks = makeModel(
            makeOrderDoc(orderId, from as OrderStatus, expectedVersion),
            makeOrderDoc(orderId, to as OrderStatus, expectedVersion + 1),
          );
          const service = makeService(mocks);

          await expect(
            service.transition(orderId, expectedVersion, to as OrderStatus),
          ).rejects.toThrow(BadRequestException);

          expect(mocks.findOneAndUpdate).not.toHaveBeenCalled();
        },
      ),
    );
  });
});
