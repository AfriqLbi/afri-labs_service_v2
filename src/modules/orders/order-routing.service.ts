import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Store, StoreDocument } from "../organisation/schemas/store.schema";
import {
  StockLevel,
  StockLevelDocument,
} from "../inventory/schemas/stock-level.schema";
import { ErrorCode, ErrorDetail } from "../../shared/types/error-codes";

/** One order line to route stock for. */
export interface RouteLine {
  variantId: string;
  qty: number;
}

/**
 * Coordinates-bearing subset of the delivery address. Only `lat`/`lng` are
 * relevant to routing distance; other address fields are ignored here.
 */
export interface DeliveryAddress {
  lat?: number;
  lng?: number;
}

/** Result of routing an order's fulfilment. */
export interface RouteResult {
  fulfillingStoreId: string;
}

/** Per-variant availability entry surfaced on routing failure. */
export interface RoutingAvailabilityDetail extends ErrorDetail {
  variantId: string;
  available: number;
}

/**
 * Great-circle distance in kilometres between two lat/lng points
 * (design.md §Online Store Order Routing step 4 tie-breaker).
 */
export function haversineKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const R = 6371; // mean Earth radius, km
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLng = (b.lng - a.lng) * toRad;
  const lat1 = a.lat * toRad;
  const lat2 = b.lat * toRad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Minimal structural view of a candidate Store document. */
interface CandidateStore {
  _id: Types.ObjectId | string;
  settings?: { fulfillmentPriority?: unknown };
  address?: { lat?: unknown; lng?: unknown };
}

/**
 * Reads `settings.fulfillmentPriority` as an ascending sort key. Missing,
 * null, or non-numeric values sort last (Infinity) so that explicitly
 * prioritised stores always win (Requirement 27.3).
 */
function fulfillmentPriority(store: CandidateStore): number {
  const raw = store.settings?.fulfillmentPriority;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (
    typeof raw === "string" &&
    raw.trim() !== "" &&
    Number.isFinite(Number(raw))
  ) {
    return Number(raw);
  }
  return Number.POSITIVE_INFINITY;
}

/** lat/lng pair read off a store/delivery address, or null when absent. */
function coordinatesOf(address?: { lat?: unknown; lng?: unknown }): {
  lat: number;
  lng: number;
} | null {
  const lat = address?.lat;
  const lng = address?.lng;
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  return { lat, lng };
}

/**
 * OrderRoutingService — physical-store fulfilment selection (Requirements
 * 27.1–27.4).
 *
 * Behaviour per design.md §Online Store Order Routing:
 *
 *  - Selling store `fulfillsFromPhysical = false` → the selling store fulfils
 *    the order itself; no stock lookups are performed (Requirement 27.1).
 *  - Otherwise, every Store in the same Country with `type = 'physical'` and
 *    `status = 'active'` is a candidate (Requirement 27.2).
 *  - A candidate qualifies only when `StockLevel.available` (the read-time
 *    `onHand - reserved` virtual — never persisted, Requirement 20.2) covers
 *    EVERY order line's qty. Availability is computed in code from fetched
 *    onHand/reserved fields; a missing StockLevel row counts as zero
 *    available (Requirement 27.2).
 *  - Qualifying stores are sorted by `settings.fulfillmentPriority`
 *    ascending, ties broken by haversine distance between the candidate's
 *    address coordinates and the delivery address (Requirement 27.3). When
 *    either side lacks coordinates the distance term is Infinity, degrading
 *    gracefully to priority-only ordering; remaining ties keep candidate
 *    query order (Requirement 27.3 fallback).
 *  - No qualifying store → HTTP 404 `NO_FULFILLING_STORE` whose details
 *    carry `{ variantId, available }` for each blocking line, where
 *    `available` is the best (maximum) availability observed for that
 *    variant across all candidate stores (Requirement 27.4).
 */
@Injectable()
export class OrderRoutingService {
  constructor(
    @InjectModel(Store.name)
    private readonly storeModel: Model<StoreDocument>,
    @InjectModel(StockLevel.name)
    private readonly stockLevelModel: Model<StockLevelDocument>,
  ) {}

  /**
   * Select the store that fulfils an order's lines.
   *
   * @param sellingStoreId   hexadecimal ObjectId of the store the order was
   *                          placed against (the "selling" store)
   * @param countryId       hexadecimal ObjectId of the order's country; when
   *                          absent/invalid the selling store's own countryId
   *                          is used as the routing country
   * @param lines            order lines to cover with physical stock
   * @param deliveryAddress  optional coordinates-bearing delivery address for
   *                          the distance tie-breaker
   * @returns `{ fulfillingStoreId }`
   */
  async route(
    sellingStoreId: string,
    countryId: string | undefined,
    lines: RouteLine[],
    deliveryAddress?: DeliveryAddress,
  ): Promise<RouteResult> {
    this.assertValidId(sellingStoreId, "sellingStoreId");

    const safeLines = Array.isArray(lines) ? lines : [];
    for (const line of safeLines) {
      if (
        typeof line?.variantId !== "string" ||
        !Types.ObjectId.isValid(line.variantId)
      ) {
        throw new BadRequestException({
          code: ErrorCode.INVALID_AMOUNT,
          message: `'${String(line?.variantId)}' is not a valid variant id`,
          details: [
            {
              field: "lines",
              message: "variantId must be an ObjectId string",
            },
          ],
        });
      }
      if (!Number.isInteger(line.qty) || line.qty < 1) {
        throw new BadRequestException({
          code: ErrorCode.INVALID_AMOUNT,
          message: `Route quantity must be a positive integer; received ${String(line?.qty)}`,
          details: [
            {
              field: "lines",
              message: "qty must be a positive integer (>= 1)",
            },
          ],
        });
      }
    }

    const sellingStore = await this.storeModel
      .findById(new Types.ObjectId(sellingStoreId))
      .exec();
    if (!sellingStore) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Store ${sellingStoreId} not found`,
      });
    }

    // Requirement 27.1 — virtual stores (and any store that does not route
    // to physical stock) fulfil from themselves; skip all stock queries.
    if (!sellingStore.fulfillsFromPhysical) {
      return { fulfillingStoreId: sellingStoreId };
    }

    const routingCountryId =
      typeof countryId === "string" && Types.ObjectId.isValid(countryId)
        ? new Types.ObjectId(countryId)
        : (sellingStore.countryId as Types.ObjectId);

    // Requirement 27.2 — candidate predicate straight from design.md.
    const candidates = (await this.storeModel
      .find({ countryId: routingCountryId, type: "physical", status: "active" })
      .exec()) as unknown as CandidateStore[];

    // Best (max) availability per variant across candidates — powers the
    // { variantId, available } diagnostics on failure (Requirement 27.4).
    const variantIds = [
      ...new Set(safeLines.map((line) => new Types.ObjectId(line.variantId))),
    ];
    const bestAvailable = new Map<string, number>();
    for (const line of safeLines) bestAvailable.set(line.variantId, 0);

    const deliveryCoords = coordinatesOf(deliveryAddress);

    type Scored = {
      id: string;
      priority: number;
      distance: number;
      order: number;
    };
    const qualifying: Scored[] = [];

    for (const [index, candidate] of candidates.entries()) {
      const candidateId = String(candidate._id);

      // One bulk read per candidate covering every routed variant.
      const levels = (await this.stockLevelModel
        .find({ storeId: candidate._id, variantId: { $in: variantIds } })
        .exec()) as unknown as Array<{
        variantId: Types.ObjectId;
        onHand?: number;
        reserved?: number;
      }>;

      const availableByVariant = new Map<string, number>();
      for (const level of levels) {
        const variantKey = String(level.variantId);
        // available = onHand - reserved, computed here at read time — the
        // virtual is never persisted (Requirement 20.2 / Property 27).
        const available = Math.max(
          (level.onHand ?? 0) - (level.reserved ?? 0),
          0,
        );
        availableByVariant.set(
          variantKey,
          Math.max(availableByVariant.get(variantKey) ?? 0, available),
        );
      }

      let coversAllLines = true;
      for (const line of safeLines) {
        const available = availableByVariant.get(line.variantId) ?? 0;
        if (available > (bestAvailable.get(line.variantId) ?? 0)) {
          bestAvailable.set(line.variantId, available);
        }
        if (available < line.qty) coversAllLines = false;
      }

      if (!coversAllLines) continue;

      const storeCoords = coordinatesOf(candidate.address);
      const distance =
        storeCoords && deliveryCoords
          ? haversineKm(storeCoords, deliveryCoords)
          : Number.POSITIVE_INFINITY;

      qualifying.push({
        id: candidateId,
        priority: fulfillmentPriority(candidate),
        distance,
        order: index,
      });
    }

    // Requirement 27.3 — priority ascending, then distance ascending, then
    // candidate query order for a deterministic final tie-break.
    qualifying.sort((a, b) =>
      a.priority !== b.priority
        ? a.priority - b.priority
        : a.distance !== b.distance
          ? a.distance - b.distance
          : a.order - b.order,
    );

    if (qualifying.length === 0) {
      const details: RoutingAvailabilityDetail[] = safeLines
        .filter((line) => (bestAvailable.get(line.variantId) ?? 0) < line.qty)
        .map((line) => ({
          field: `lines.variantId`,
          message: `variant ${line.variantId}: requested ${line.qty}, best available across physical stores ${bestAvailable.get(line.variantId) ?? 0}`,
          variantId: line.variantId,
          available: bestAvailable.get(line.variantId) ?? 0,
        }));

      throw new NotFoundException({
        code: ErrorCode.NO_FULFILLING_STORE,
        message:
          "No physical store in the order's country can fulfil every line from available stock",
        details,
      });
    }

    return { fulfillingStoreId: qualifying[0].id };
  }

  private assertValidId(value: string, fieldName: string): void {
    if (typeof value !== "string" || !Types.ObjectId.isValid(value)) {
      throw new BadRequestException({
        code: ErrorCode.INVALID_AMOUNT,
        message: `'${String(value)}' is not a valid ${fieldName}`,
        details: [
          { field: fieldName, message: "must be an ObjectId string" },
        ],
      });
    }
  }
}
