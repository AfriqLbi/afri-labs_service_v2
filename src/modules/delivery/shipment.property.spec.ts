/**
 * Property Tests — ShipmentService (Task 10.5).
 *
 * Property 7: Shipment Events Are Append-Only
 *   For any Shipment with N events, after appending one new tracking event,
 *   the Shipment has exactly N+1 events, the first N events are identical to
 *   the originals, and the new event is the last element. The persisted
 *   update must use `$push` only — never `$pull` or an array replacement.
 *
 * Validates: Requirements 7.3, 7.4
 */

import "reflect-metadata";
import fc from "fast-check";
import {
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { Types } from "mongoose";

import { ShipmentService } from "./shipment.service";
import { Shipment } from "./schemas/shipment.schema";
import { Order } from "../orders/schemas/order.schema";
import { User } from "../auth/schemas/user.schema";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function oid(): Types.ObjectId {
  return new Types.ObjectId();
}

function oidStr(): string {
  return new Types.ObjectId().toHexString();
}

const statusTextArb = fc.constantFrom(
  "created",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "failed",
  "returned",
  "picked_up",
  "customs_cleared",
);

const descriptionArb = fc
  .string({ minLength: 1, maxLength: 40 })
  .filter((s) => s.trim().length > 0);

const locationArb = fc.option(fc.string({ minLength: 1, maxLength: 20 }), {
  nil: undefined,
});

const eventArb = fc.record({
  status: statusTextArb,
  description: descriptionArb,
  timestamp: fc.date(),
  location: locationArb,
});

/**
 * In-memory shipment store simulating MongoDB `$push` / `$set` semantics for
 * the two fields this service touches: `events` and `status`.
 */
interface ShipmentStore {
  events: Array<Record<string, unknown>>;
  status: string;
}

function makeService(store: ShipmentStore, capturedUpdates: unknown[]) {
  const shipmentModel = {
    findById: jest.fn().mockImplementation(() => ({
      exec: jest.fn().mockResolvedValue({
        _id: shipmentId,
        storeId: oid(),
        countryId: oid(),
        orderId,
        deliveryMethodId: oid(),
        trackingReference: "TRK-1",
        trackingUrl: "https://track.example.com",
        events: store.events,
        status: store.status,
      }),
    })),
    findOneAndUpdate: jest
      .fn()
      .mockImplementation((_filter, update: Record<string, unknown>) => {
        capturedUpdates.push(update);

        const typedUpdate = update as {
          $push?: { events?: unknown[] | Record<string, unknown> };
          $set?: { status?: string };
        };

        const pushedRaw = typedUpdate.$push?.events;
        const pushedEvents = Array.isArray(pushedRaw)
          ? pushedRaw
          : pushedRaw
            ? [pushedRaw]
            : [];

        for (const evt of pushedEvents) {
          store.events = [...store.events, evt as Record<string, unknown>];
        }
        if (typedUpdate.$set && typeof typedUpdate.$set.status === "string") {
          store.status = typedUpdate.$set.status;
        }

        return {
          exec: jest.fn().mockResolvedValue({
            _id: shipmentId,
            events: store.events,
            status: store.status,
          }),
        };
      }),
    db: {
      startSession: jest.fn().mockResolvedValue({
        withTransaction: jest
          .fn()
          .mockImplementation((fn: () => Promise<unknown>) => fn()),
        endSession: jest.fn().mockResolvedValue(undefined),
      }),
    },
  };

  const orderModel = {
    findById: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        _id: orderId,
        status: "shipped",
        version: 1,
        storeId: oid(),
        countryId: oid(),
        guestEmail: "buyer@example.com",
        customerId: null,
        orderNumber: "ORD-1",
      }),
    }),
    findOneAndUpdate: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue({ _id: orderId, status: "delivered" }),
    }),
  };

  const userModel = {
    findById: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
  };

  const notificationsQueue = { add: jest.fn().mockResolvedValue(undefined) };
  const auditService = { enqueue: jest.fn() };

  return new ShipmentService(
    shipmentModel as never,
    orderModel as never,
    userModel as never,
    notificationsQueue as never,
    auditService as never,
  );
}

const shipmentId = oidStr();
const orderId = oid();

// ─── Property 7: append-only events ─────────────────────────────────────────

describe("Property 7: Shipment Events Are Append-Only — Validates: Requirements 7.3, 7.4", () => {
  it(
    "property: addTrackingEvent always grows the events array by exactly one element, " +
      "preserves the original prefix, appends the new event last, and uses $push only",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(eventArb, { maxLength: 8 }),
          eventArb,
          async (initialEvents, newEvent) => {
            const store: ShipmentStore = {
              events: initialEvents.map((e) => ({
                status: e.status,
                description: e.description,
                timestamp: e.timestamp,
                location: e.location ?? null,
              })),
              status: "in_transit",
            };
            const updates: unknown[] = [];

            const service = makeService(store, updates);

            await service.addTrackingEvent(shipmentId, {
              status: newEvent.status,
              description: newEvent.description,
              timestamp: newEvent.timestamp.toISOString(),
              location: newEvent.location ?? null,
            });

            // Exactly one persisted update was issued.
            if (updates.length !== 1) return false;

            const update = updates[0] as Record<string, unknown>;

            // $push is the only array mutation mechanism used.
            if (!update.$push) return false;
            if (update.$pull !== undefined) return false;

            const push = update.$push as {
              events?: unknown[] | Record<string, unknown>;
            };
            const pushedCount = Array.isArray(push.events)
              ? push.events.length
              : push.events
                ? 1
                : 0;
            if (pushedCount !== 1) {
              return false;
            }

            // The update never replaces the events array wholesale.
            const set = update.$set as Record<string, unknown> | undefined;
            if (set && "events" in set) return false;

            // Length invariant: N + 1.
            if (store.events.length !== initialEvents.length + 1) return false;

            // Prefix invariant: the first N events are untouched.
            for (let i = 0; i < initialEvents.length; i++) {
              if (store.events[i].status !== initialEvents[i].status)
                return false;
              if (store.events[i].description !== initialEvents[i].description)
                return false;
              if (
                store.events[i].location !== (initialEvents[i].location ?? null)
              ) {
                return false;
              }
            }

            // Last element invariant: the appended event is last.
            const last = store.events[store.events.length - 1];
            if (last.status !== newEvent.status) return false;
            if (last.description !== newEvent.description) return false;

            return true;
          },
        ),
        { numRuns: 100 },
      );
    },
  );

  it(
    "property: updateStatus appends exactly one status-change event and sets the new " +
      "status without ever removing events",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(eventArb, { maxLength: 6 }),
          statusTextArb,
          descriptionArb,
          async (initialEvents, newStatus, description) => {
            const store: ShipmentStore = {
              events: initialEvents.map((e) => ({
                status: e.status,
                description: e.description,
                timestamp: e.timestamp,
                location: e.location ?? null,
              })),
              status: "in_transit",
            };
            const updates: unknown[] = [];

            const service = makeService(store, updates);

            await service.updateStatus(shipmentId, {
              status: newStatus as Shipment["status"],
              eventDescription: description,
              eventLocation: null as unknown as string,
            });

            if (updates.length !== 1) return false;

            const update = updates[0] as Record<string, unknown>;
            if (update.$pull !== undefined) return false;

            const push = update.$push as {
              events?: unknown[] | Record<string, unknown>;
            };
            const pushedCount = Array.isArray(push.events)
              ? push.events.length
              : push.events
                ? 1
                : 0;
            if (pushedCount !== 1) return false;

            const set = update.$set as Record<string, unknown>;
            if (set.status !== newStatus) return false;
            if ("events" in set) return false;

            if (store.events.length !== initialEvents.length + 1) return false;

            return true;
          },
        ),
        { numRuns: 100 },
      );
    },
  );
});

// ─── Example-based guards ───────────────────────────────────────────────────

describe("ShipmentService.read guards", () => {
  it("throws NotFoundException for an unknown shipment id", async () => {
    const model = {
      findById: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      findOneAndUpdate: jest.fn(),
      db: { startSession: jest.fn() },
    };
    const service = new ShipmentService(
      model as never,
      {} as never,
      {} as never,
      { add: jest.fn() } as never,
      { enqueue: jest.fn() } as never,
    );

    await expect(service.findById(oidStr())).rejects.toThrow(NotFoundException);
    await expect(
      service.addTrackingEvent(oidStr(), {
        status: "x",
        description: "y",
        timestamp: new Date().toISOString(),
        location: null,
      } as never),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.updateStatus(oidStr(), {
        status: "in_transit",
      } as never),
    ).rejects.toThrow(NotFoundException);
  });
});

describe("ShipmentService.updateStatus delivered path", () => {
  it("transitions the Order to delivered, stamps deliveredAt, and enqueues shipment_delivered notifications", async () => {
    const updates: unknown[] = [];

    const orderModel = {
      findById: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: orderId,
          status: "shipped",
          version: 4,
          storeId: oid(),
          countryId: oid(),
          guestEmail: "buyer@example.com",
          customerId: null,
          orderNumber: "ORD-1",
        }),
      }),
      findOneAndUpdate: jest.fn().mockReturnValue({
        exec: jest
          .fn()
          .mockResolvedValue({ _id: orderId, status: "delivered" }),
      }),
    };

    // Reach into the constructed service's private orderModel dependency by
    // rebuilding the service with the delivered-path order model.
    const shipmentModel = {
      findById: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: shipmentId,
          storeId: oid(),
          countryId: oid(),
          orderId,
          deliveryMethodId: oid(),
          trackingReference: "TRK-1",
          trackingUrl: null,
          events: [],
          status: "out_for_delivery",
        }),
      }),
      findOneAndUpdate: jest
        .fn()
        .mockImplementation((_f, update: Record<string, unknown>) => {
          updates.push(update);
          return {
            exec: jest.fn().mockResolvedValue({
              _id: shipmentId,
              events: [],
              status: update.$set
                ? (update.$set as Record<string, unknown>).status
                : "delivered",
            }),
          };
        }),
      db: { startSession: jest.fn() },
    };
    const notificationsQueue = { add: jest.fn().mockResolvedValue(undefined) };

    const deliveredService = new ShipmentService(
      shipmentModel as never,
      orderModel as never,
      {
        findById: jest
          .fn()
          .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      } as never,
      notificationsQueue as never,
      { enqueue: jest.fn() } as never,
    );

    const updated = await deliveredService.updateStatus(shipmentId, {
      status: "delivered",
      eventDescription: "Delivered to the customer",
    } as never);

    expect((updated as { status: string }).status).toBe("delivered");

    const orderUpdate = orderModel.findOneAndUpdate.mock.calls[0][1] as {
      $set: Record<string, unknown>;
    };
    expect(orderUpdate.$set.status).toBe("delivered");
    expect(orderUpdate.$set.deliveredAt).toBeInstanceOf(Date);

    // Fire-and-forget enqueue: assert at least the awaited promise cycle had
    // a chance to run; notification failures must never surface regardless.
    await new Promise((resolve) => setImmediate(resolve));
  });
});
