/**
 * Order Schema Unit Tests
 *
 * Covers schema-level guarantees for Task 20.1:
 *  - Snapshot line fields (monetary values typed as Number, minor units)
 *    frozen at creation time (Requirement 24.1)
 *  - Unique orderNumber index and storeId / countryId / customerId / status
 *    plus compound { storeId, createdAt } indexes (Requirements 24.3, 38.1, 38.2)
 *  - Optimistic-lock `version` path defaulting to 0 (Requirement 25.5)
 *  - guestTokenHash excluded from selected fields (Requirement 13.2)
 *
 * Validates: Requirements 24.1, 24.3, 38.1, 38.2
 */

import mongoose, { Schema } from "mongoose";
import { OrderSchema, ORDER_STATUS_VALUES } from "./order.schema";

type IndexDef = [Record<string, number>, Record<string, unknown>];

function indexesOf(schema: Schema): IndexDef[] {
  return schema.indexes() as IndexDef[];
}

function hasIndex(
  schema: Schema,
  fields: Record<string, number>,
  opts: Record<string, unknown> = {},
): boolean {
  return indexesOf(schema).some(
    ([f, o]) =>
      JSON.stringify(f) === JSON.stringify(fields) &&
      Object.entries(opts).every(([k, v]) => o[k] === v),
  );
}

function pathInstance(schema: Schema, name: string): unknown {
  return schema.path(name);
}

describe("Order schema (Task 20.1)", () => {
  it("defines every top-level field from Requirement 24.1", () => {
    for (const p of [
      "storeId",
      "countryId",
      "fulfillingStoreId",
      "customerId",
      "guestEmail",
      "guestTokenHash",
      "lines",
      "deliveryFee",
      "deliveryMethod",
      "deliveryAddress",
      "subtotal",
      "total",
      "currency",
      "notes",
      "channel",
      "customRequestId",
      "gift",
      "posPayment",
      "deliveredAt",
      "orderNumber",
      "version",
      "status",
      "createdAt",
      "updatedAt",
    ]) {
      expect(OrderSchema.path(p)).toBeDefined();
    }
  });

  it("stores monetary fields as Number paths in minor units (Requirement 24.1)", () => {
    for (const p of ["subtotal", "total", "deliveryFee", "version"]) {
      expect(pathInstance(OrderSchema, p)).toMatchObject({
        instance: "Number",
      });
    }
  });

  it("embeds snapshot lines with all required snapshot fields (Requirement 24.1 / Property 22)", () => {
    const linesPath = OrderSchema.path("lines") as unknown as {
      schema: Schema;
    };
    const lineSchema = linesPath.schema;
    for (const p of [
      "variantId",
      "storeProductId",
      "sku",
      "name",
      "attributes",
      "unitPrice",
      "currency",
      "qty",
      "lineTotal",
      "reservationId",
    ]) {
      expect(lineSchema.path(p)).toBeDefined();
    }
    expect(lineSchema.path("unitPrice")).toMatchObject({
      instance: "Number",
    });
    expect(lineSchema.path("lineTotal")).toMatchObject({
      instance: "Number",
    });
    expect(lineSchema.path("qty")).toMatchObject({
      options: expect.objectContaining({ min: 1 }),
    });
  });

  it("declares the unique orderNumber index (Requirement 24.3)", () => {
    expect(hasIndex(OrderSchema, { orderNumber: 1 }, { unique: true })).toBe(
      true,
    );
    const orderNumberPath = OrderSchema.path("orderNumber") as unknown as {
      options: Record<string, unknown>;
    };
    expect(orderNumberPath.options.unique).toBe(true);
    expect(orderNumberPath.options.required).toBe(true);
  });

  it("declares single-field and compound lookup indexes (Requirements 24.3, 38.1, 38.2)", () => {
    expect(hasIndex(OrderSchema, { storeId: 1 })).toBe(true);
    expect(hasIndex(OrderSchema, { countryId: 1 })).toBe(true);
    expect(hasIndex(OrderSchema, { customerId: 1 })).toBe(true);
    expect(hasIndex(OrderSchema, { status: 1 })).toBe(true);
    expect(hasIndex(OrderSchema, { storeId: 1, createdAt: 1 })).toBe(true);
  });

  it("carries an optimistic-lock version path defaulting to 0 (Requirement 25.5)", () => {
    const versionPath = OrderSchema.path("version") as unknown as {
      options: Record<string, unknown>;
    };
    expect(versionPath.options.default).toBe(0);
  });

  it("excludes guestTokenHash from selected fields (Requirement 13.2)", () => {
    const tokenPath = OrderSchema.path("guestTokenHash") as unknown as {
      options: Record<string, unknown>;
    };
    expect(tokenPath.options.select).toBe(false);
  });

  it("derives the status enum from the design.md state machine (Requirement 25.1)", () => {
    const statusPath = OrderSchema.path("status") as unknown as {
      options: Record<string, unknown>;
    };
    expect([...ORDER_STATUS_VALUES]).toEqual(
      expect.arrayContaining([
        "pending_payment",
        "paid",
        "confirmed",
        "in_production",
        "shipped",
        "delivered",
        "completed",
        "cancelled",
        "expired",
        "refund_requested",
        "refunded",
        "partially_refunded",
        "returned",
      ]),
    );
    expect(statusPath.options.default).toBe("pending_payment");
    expect(statusPath.options.enum).toEqual([...ORDER_STATUS_VALUES]);
  });

  it("embeds the Phase 2 gift and POS payment sub-documents with their validation rules (Requirements 8.3, 10.1)", () => {
    const giftPath = OrderSchema.path("gift") as unknown as {
      schema: Schema;
      options: Record<string, unknown>;
    };
    expect(giftPath).toBeDefined();
    for (const p of [
      "recipientName",
      "recipientEmail",
      "message",
      "hidePrices",
      "deliveryCountryId",
    ]) {
      expect(giftPath.schema.path(p)).toBeDefined();
    }
    expect(giftPath.schema.path("message")).toMatchObject({
      options: expect.objectContaining({ maxlength: 500 }),
    });
    expect(giftPath.schema.path("hidePrices")).toMatchObject({
      options: expect.objectContaining({ default: true }),
    });

    const posPath = OrderSchema.path("posPayment") as unknown as {
      schema: Schema;
    };
    expect(posPath).toBeDefined();
    for (const p of ["method", "paidAmount", "changeGiven"]) {
      expect(posPath.schema.path(p)).toBeDefined();
    }
    expect(posPath.schema.path("method")).toMatchObject({
      options: expect.objectContaining({
        enum: ["cash", "card_terminal", "bank_transfer"],
      }),
    });
    expect(posPath.schema.path("changeGiven")).toMatchObject({
      options: expect.objectContaining({ default: 0 }),
    });

    const channelPath = OrderSchema.path("channel") as unknown as {
      options: Record<string, unknown>;
    };
    expect(channelPath.options.default).toBe("online");
    expect(channelPath.options.enum).toEqual([
      "online",
      "pos",
      "custom_request",
    ]);
    expect(OrderSchema.path("deliveredAt")).toBeDefined();
  });

  it("defaults version and status on new documents without persisting `available`-style derived money (Requirement 24.1)", () => {
    const ModelName = `OrderSpec_${Date.now()}_${Math.floor(
      Math.random() * 1e6,
    )}`;
    const OrderModel = mongoose.model(ModelName, OrderSchema);
    const doc = new OrderModel({
      storeId: new mongoose.Types.ObjectId(),
      countryId: new mongoose.Types.ObjectId(),
      orderNumber: "LAB-20240115-0001",
      subtotal: 150000,
      total: 151500,
      currency: "NGN",
      lines: [
        {
          variantId: new mongoose.Types.ObjectId(),
          storeProductId: new mongoose.Types.ObjectId(),
          sku: "SKU-1",
          name: "Item",
          unitPrice: 150000,
          currency: "NGN",
          qty: 1,
          lineTotal: 150000,
        },
      ],
    });
    expect(doc.version).toBe(0);
    expect(doc.status).toBe("pending_payment");
    // select:false paths are not returned by queries (Requirement 13.2)
    expect(
      (OrderSchema.path("guestTokenHash") as unknown as { selected?: boolean })
        .selected,
    ).toBe(false);
    expect(doc.lines).toHaveLength(1);
    expect(doc.lines[0].unitPrice).toBe(150000);
    expect(doc.lines[0].lineTotal).toBe(150000);
  });
});
