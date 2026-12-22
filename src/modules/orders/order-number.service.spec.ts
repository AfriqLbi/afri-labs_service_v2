import { Model, Types } from "mongoose";
import type { CounterDocument } from "../inventory/schemas/counter.schema";
import { OrderNumberService, utcDateKey } from "./order-number.service";

/**
 * Unit tests for OrderNumberService (Requirement 24.2).
 *
 * The Counter Model is fully mocked — these tests assert the atomic
 * findOneAndUpdate($inc / upsert) invocation contract, the
 * `{STORE_CODE}-{YYYYMMDD}-{SEQ4}` formatting rules, UTC date derivation,
 * storeCode passthrough, and duplicate-key retry behaviour. All date
 * behaviour is frozen deterministically via jest.setSystemTime.
 */

const STORE_ID = "65f1a2b3c4d5e6f7a8b9c0d1";
const FROZEN_UTC_DAY = new Date(Date.UTC(2025, 0, 1, 14, 30, 5, 123)); // 2025-01-01T14:30:05Z

function duplicateKeyError(): Error {
  const err = new Error(
    "E11000 duplicate key error collection: labi.counters index: storeId_1_date_1",
  );
  Object.assign(err, { code: 11000 });
  return err;
}

describe("utcDateKey", () => {
  it("formats a UTC instant as YYYYMMDD with zero-padded month and day", () => {
    expect(utcDateKey(FROZEN_UTC_DAY)).toBe("20250101");
  });

  it("uses UTC, not local time (day boundary)", () => {
    // 2025-06-15T23:30Z is still June 15 UTC but June 16 in UTC+3 local time.
    expect(utcDateKey(new Date(Date.UTC(2025, 5, 15, 23, 30)))).toBe(
      "20250615",
    );
    // Conversely a local-time-early instant maps to the later UTC day.
    expect(utcDateKey(new Date(Date.UTC(2025, 5, 16, 0, 30)))).toBe("20250616");
  });
});

describe("OrderNumberService", () => {
  let service: OrderNumberService;
  let findOneAndUpdate: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(FROZEN_UTC_DAY);

    findOneAndUpdate = jest.fn();
    const counterModel = { findOneAndUpdate } as unknown;
    service = new OrderNumberService(counterModel as Model<CounterDocument>);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function givenSeq(seq: number): void {
    findOneAndUpdate.mockResolvedValueOnce({
      storeId: STORE_ID,
      date: "20250101",
      seq,
    });
  }

  describe("formatting", () => {
    it.each([
      [1, "LAG-20250101-0001"],
      [42, "LAG-20250101-0042"],
      [9999, "LAG-20250101-9999"],
      [10000, "LAG-20250101-10000"],
      [123456, "LAG-20250101-123456"],
    ])("seq %i → %s", async (seq, expected) => {
      givenSeq(seq);
      await expect(service.generateOrderNumber(STORE_ID, "LAG")).resolves.toBe(
        expected,
      );
    });

    it("passes the storeCode segment through verbatim", async () => {
      givenSeq(7);
      await expect(
        service.generateOrderNumber(STORE_ID, "ABJ12"),
      ).resolves.toBe("ABJ12-20250101-0007");
    });

    it("derives the date segment from today's UTC calendar day", async () => {
      givenSeq(1);
      await expect(
        service.generateOrderNumber(STORE_ID, "LAG"),
      ).resolves.toContain("-20250101-");
    });
  });

  describe("atomic counter invocation", () => {
    it("calls findOneAndUpdate with $inc, new, and upsert on the { storeId, date } key", async () => {
      givenSeq(3);
      await service.generateOrderNumber(STORE_ID, "LAG");

      expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter, update, options] = findOneAndUpdate.mock.calls[0];
      expect(filter.date).toBe("20250101");
      expect(filter.storeId).toBeInstanceOf(Types.ObjectId);
      expect(String(filter.storeId)).toBe(STORE_ID);
      expect(update).toEqual({ $inc: { seq: 1 } });
      expect(options).toEqual({ new: true, upsert: true });
    });
  });

  describe("duplicate-key upsert race", () => {
    it("retries the findOneAndUpdate when a 11000 duplicate-key error occurs, then succeeds", async () => {
      findOneAndUpdate
        .mockRejectedValueOnce(duplicateKeyError())
        .mockResolvedValueOnce({ seq: 2 });

      await expect(service.generateOrderNumber(STORE_ID, "LAG")).resolves.toBe(
        "LAG-20250101-0002",
      );
      expect(findOneAndUpdate).toHaveBeenCalledTimes(2);
      // Every retry uses the identical atomic invocation contract.
      for (const call of findOneAndUpdate.mock.calls) {
        expect(call[1]).toEqual({ $inc: { seq: 1 } });
        expect(call[2]).toEqual({ new: true, upsert: true });
      }
    });

    it("propagates non-duplicate errors immediately without retrying", async () => {
      findOneAndUpdate.mockRejectedValueOnce(new Error("connection lost"));

      await expect(
        service.generateOrderNumber(STORE_ID, "LAG"),
      ).rejects.toThrow("connection lost");
      expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    });

    it("gives up after the bounded retry count on persistent duplicate-key errors", async () => {
      findOneAndUpdate.mockRejectedValue(duplicateKeyError());

      await expect(
        service.generateOrderNumber(STORE_ID, "LAG"),
      ).rejects.toBeInstanceOf(Error);
      expect(findOneAndUpdate).toHaveBeenCalledTimes(3);
    });
  });
});
