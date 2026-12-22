import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  Counter,
  CounterDocument,
} from "../inventory/schemas/counter.schema";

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
 * OrderNumberService — atomic per-store daily order-number generation
 * (Requirement 24.2).
 *
 * Format: `{STORE_CODE}-{YYYYMMDD}-{SEQ4}` where SEQ4 is the per-store daily
 * sequence zero-padded to 4 digits (e.g. `LAG-20250101-0042`). Sequences past
 * 9999 are not truncated — the numeric segment simply grows (`...-10000`).
 */
@Injectable()
export class OrderNumberService {
  constructor(
    @InjectModel(Counter.name)
    private readonly counterModel: Model<CounterDocument>,
  ) {}

  async generateOrderNumber(
    storeId: string,
    storeCode: string,
  ): Promise<string> {
    const date = utcDateKey(new Date());

    let counter: CounterDocument | null = null;
    for (let attempt = 1; attempt <= MAX_UPSERT_ATTEMPTS; attempt++) {
      try {
        counter = await this.counterModel.findOneAndUpdate(
          { storeId: new Types.ObjectId(storeId), date },
          { $inc: { seq: 1 } },
          { new: true, upsert: true },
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
      throw new Error("OrderNumberService failed to obtain a counter document");
    }

    const seq = String(counter.seq).padStart(4, "0");
    return `${storeCode}-${date}-${seq}`;
  }
}
