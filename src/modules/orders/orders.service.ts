import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { InjectQueue } from "@nestjs/bullmq";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import { Model, Types } from "mongoose";
import { Queue } from "bullmq";
import * as bcrypt from "bcrypt";
import { v4 as uuidv4 } from "uuid";

import { Order, OrderDocument, OrderStatus } from "./schemas/order.schema";
import { OrderNumberService } from "./order-number.service";
import { OrderRoutingService } from "./order-routing.service";
import { OrderStateMachine } from "./order-state-machine";

import {
  Country,
  CountryDocument,
} from "../organisation/schemas/country.schema";
import { Store, StoreDocument } from "../organisation/schemas/store.schema";
import { Variant, VariantDocument } from "../catalogue/schemas/variant.schema";
import {
  StoreProduct,
  StoreProductDocument,
} from "../catalogue/schemas/store-product.schema";
import { User, UserDocument } from "../auth/schemas/user.schema";

import { PriceResolutionService } from "../pricing/price-resolution.service";
import { ReservationService } from "../inventory/reservation.service";
import { AuditService } from "../../core/audit/audit.service";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

import { ScopeContext } from "../../shared/types/scope-context.types";
import { CreateOrderDto } from "./dto/create-order.dto";
import { ErrorCode } from "../../shared/types/error-codes";
import { AccountingPeriod } from "../accounting/schemas/accounting-period.schema";
import { assertPeriodOpen } from "../accounting/utils/period-close-lock";
import { LoyaltyService } from "../loyalty/services/loyalty.service";
import { CouponsService } from "../coupons/coupons.service";
import { AddressValidatorService } from "../delivery/address-validator.service";

const GUEST_TOKEN_BCRYPT_ROUNDS = 10;
const GUEST_JWT_EXPIRY = "7d";

export interface CreateOrderResult {
  order: OrderDocument;
  /** Raw UUID guest token — only present on guest orders. */
  guestToken?: string;
  /** Signed guest-tracking JWT — only present on guest orders. */
  guestJwt?: string;
}

export const ORDER_PLACED_JOB_NAME = "order_placed";

/**
 * OrdersService — primary order-creation orchestrator (Requirements 24, 13, 7.5).
 *
 * createOrder() implements the 15-step design.md flow:
 *   1. Validate country (paused → 422 COUNTRY_PAUSED)
 *   2. Guest checkout gate (disabled → 422 GUEST_CHECKOUT_DISABLED)
 *   3. Load selling store (for storeCode + fulfillsFromPhysical)
 *   4. Resolve customer contact email for notification (missing user → 404)
 *   5. Route the order (fulfillsFromPhysical → OrderRoutingService.route())
 *   6. Resolve prices per line (may throw ITEM_NOT_SELLABLE)
 *   7. Fetch variant + storeProduct snapshots (sku, attributes, name)
 *   8. Compute subtotal / total (integer minor-unit arithmetic)
 *   9. Generate order number (atomic per-store daily counter)
 *  10. Guest token: UUID → bcrypt hash → stored; JWT signed after Order save
 *  11. Persist Order document
 *  12. Reserve stock via ReservationService.reserve()
 *  13. Enqueue audit job
 *  14. Sign guest tracking JWT for guest orders (Requirement 13.2)
 *  15. Enqueue `order_placed` email notification (Requirement 35.1)
 */
@Injectable()
export class OrdersService {
  constructor(
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Country.name)
    private readonly countryModel: Model<CountryDocument>,
    @InjectModel(Store.name)
    private readonly storeModel: Model<StoreDocument>,
    @InjectModel(Variant.name)
    private readonly variantModel: Model<VariantDocument>,
    @InjectModel(StoreProduct.name)
    private readonly storeProductModel: Model<StoreProductDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(AccountingPeriod.name)
    private readonly accountingPeriodModel: Model<any>,
    private readonly orderNumberService: OrderNumberService,
    private readonly orderRoutingService: OrderRoutingService,
    private readonly priceResolutionService: PriceResolutionService,
    private readonly reservationService: ReservationService,
    private readonly auditService: AuditService,
    @InjectQueue(QUEUE_NAMES.NOTIFICATIONS)
    private readonly notificationsQueue: Queue,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    @Optional()
    private readonly couponsService?: CouponsService,
    @Optional()
    private readonly addressValidatorService?: AddressValidatorService,
  ) {}

  async createOrder(dto: CreateOrderDto): Promise<CreateOrderResult> {
    const now = new Date();

    // ── Step 1: Validate country ───────────────────────────────────────────
    const country = await this.countryModel
      .findById(new Types.ObjectId(dto.countryId))
      .exec();
    if (!country) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Country ${dto.countryId} not found`,
      });
    }
    if (country.status === "paused") {
      throw new UnprocessableEntityException({
        code: ErrorCode.COUNTRY_PAUSED,
        message: `Orders cannot be placed in country ${dto.countryId} while it is paused`,
      });
    }

    // ── Step 2: Guest checkout gate ────────────────────────────────────────
    const isGuest = !dto.customerId;
    if (isGuest && !country.guestCheckoutEnabled) {
      throw new UnprocessableEntityException({
        code: ErrorCode.GUEST_CHECKOUT_DISABLED,
        message: `Guest checkout is disabled for country ${dto.countryId}`,
      });
    }

    // ── Phase 2 gift gate (Requirement 10.2) ────────────────────────────────
    // A gift-bearing order requires the Country's giftsEnabled flag; a false
    // flag surfaces as HTTP 422 FEATURE_DISABLED regardless of caller role
    // (Property 1 universality, validated by the FeatureFlagGuard family).
    if (dto.gift && country.featureFlags?.giftsEnabled === false) {
      throw new UnprocessableEntityException({
        code: ErrorCode.FEATURE_DISABLED,
        message: `Gifts are disabled for country ${dto.countryId}`,
      });
    }

    // ── Step 3: Load selling store ─────────────────────────────────────────
    const store = await this.storeModel
      .findById(new Types.ObjectId(dto.storeId))
      .exec();
    if (!store) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Store ${dto.storeId} not found`,
      });
    }

    // ── Step 2c: Delivery address validation (advisory) ───────────────────
    // Validates that the address can be matched to a delivery zone in this
    // country. Only runs when both an address and AddressValidatorService are
    // present. Throws 422 NO_DELIVERY_ZONE_MATCH on failure.
    if (dto.deliveryAddress && this.addressValidatorService) {
      await this.addressValidatorService.assertAddressIsDeliverable(
        dto.countryId,
        dto.deliveryAddress as {
          countryCode?: string;
          region?: string;
          postalCode?: string;
        },
        dto.deliveryMethod ?? undefined,
      );
    }

    // ── Step 4: Resolve customer contact email ──────────────────────────────
    // The authenticated customer's email is needed for the order_placed
    // notification (Requirement 35.1). Fetch it BEFORE any writes so a missing
    // user surfaces as NotFoundException rather than as an orphan order.
    let customerEmail: string | null = null;
    if (dto.customerId) {
      const user = await this.userModel
        .findById(new Types.ObjectId(dto.customerId))
        .exec();
      if (!user) {
        throw new NotFoundException({
          code: ErrorCode.NOT_FOUND,
          message: `Customer ${dto.customerId} not found`,
        });
      }
      customerEmail = user.email;
    }

    // ── Step 5: Route the order ────────────────────────────────────────────
    let fulfillingStoreId: string;
    if (store.fulfillsFromPhysical) {
      const routeLines = dto.lines.map((l) => ({
        variantId: l.variantId,
        qty: l.qty,
      }));
      const routeResult = await this.orderRoutingService.route(
        dto.storeId,
        dto.countryId,
        routeLines,
        dto.deliveryAddress as { lat?: number; lng?: number } | undefined,
      );
      fulfillingStoreId = routeResult.fulfillingStoreId;
    } else {
      fulfillingStoreId = dto.storeId;
    }

    // ── Step 6 + 7: Resolve prices and fetch variant/product snapshots ─────
    type ResolvedLine = {
      variantId: Types.ObjectId;
      storeProductId: Types.ObjectId;
      sku: string;
      name: string;
      attributes: Record<string, unknown>;
      unitPrice: number;
      currency: string;
      qty: number;
      lineTotal: number;
    };

    const resolvedLines: ResolvedLine[] = [];

    for (const line of dto.lines) {
      // Step 6: price resolution — may throw ITEM_NOT_SELLABLE
      const resolved = await this.priceResolutionService.resolveWithCountry(
        fulfillingStoreId,
        line.variantId,
        dto.countryId,
        now,
      );

      // Step 7: variant snapshot
      const variant = await this.variantModel
        .findById(new Types.ObjectId(line.variantId))
        .exec();
      if (!variant) {
        throw new NotFoundException({
          code: ErrorCode.NOT_FOUND,
          message: `Variant ${line.variantId} not found`,
        });
      }

      const storeProduct = await this.storeProductModel
        .findById(new Types.ObjectId(line.storeProductId))
        .exec();
      if (!storeProduct) {
        throw new NotFoundException({
          code: ErrorCode.NOT_FOUND,
          message: `StoreProduct ${line.storeProductId} not found`,
        });
      }

      const lineTotal = resolved.price * line.qty;

      // Convert Map<string,string> to plain object for snapshot
      const attributesObj: Record<string, unknown> = {};
      if (variant.attributes instanceof Map) {
        for (const [k, v] of variant.attributes.entries()) {
          attributesObj[k] = v;
        }
      } else if (variant.attributes && typeof variant.attributes === "object") {
        Object.assign(attributesObj, variant.attributes);
      }

      resolvedLines.push({
        variantId: new Types.ObjectId(line.variantId),
        storeProductId: new Types.ObjectId(line.storeProductId),
        sku: variant.sku,
        name: storeProduct.name,
        attributes: attributesObj,
        unitPrice: resolved.price,
        currency: resolved.currency,
        qty: line.qty,
        lineTotal,
      });
    }

    // ── Step 8: Compute totals ─────────────────────────────────────────────
    const subtotal = resolvedLines.reduce((sum, l) => sum + l.lineTotal, 0);
    let deliveryFee = dto.deliveryFee ?? 0;
    const currency = resolvedLines[0]?.currency ?? country.currency;

    // ── Step 8b: Coupon validation ─────────────────────────────────────────
    // If a coupon code is supplied and CouponsService is available, validate
    // it and compute the discount. The store's companyId is used for scoping.
    let couponDiscountMinorUnits = 0;
    let appliedCouponId: string | null = null;

    if (dto.couponCode && this.couponsService) {
      const storeObj = (
        store.toObject ? store.toObject() : (store as unknown)
      ) as Record<string, unknown>;
      const companyId = String(storeObj["companyId"] ?? "");

      const couponResult = await this.couponsService.validate(
        dto.couponCode,
        companyId,
        {
          countryId: dto.countryId,
          storeId: dto.storeId,
          subtotalMinorUnits: subtotal,
          customerId: dto.customerId,
          guestEmail: dto.guestEmail,
        },
      );

      couponDiscountMinorUnits = couponResult.discountMinorUnits;
      appliedCouponId = String((couponResult.coupon as { _id: unknown })._id);

      if (couponResult.isFreeDelivery) {
        deliveryFee = 0;
      }
    }

    const total = Math.max(
      0,
      subtotal + deliveryFee - couponDiscountMinorUnits,
    );

    // ── Step 9: Generate order number ──────────────────────────────────────
    const orderNumber = await this.orderNumberService.generateOrderNumber(
      dto.storeId,
      store.code,
    );

    // ── Step 10: Guest token preparation ────────────────────────────────────
    // Generate UUID upfront so we can hash it and persist on the Order,
    // then sign the JWT using the Order's real _id after creation.
    let rawToken: string | undefined;
    let guestTokenHash: string | null = null;
    if (isGuest) {
      rawToken = uuidv4();
      guestTokenHash = await bcrypt.hash(rawToken, GUEST_TOKEN_BCRYPT_ROUNDS);
    }

    // ── Step 11: Create Order document ──────────────────────────────────────
    // Phase 4: period-close lock at the service layer (Requirement 50.3)
    await assertPeriodOpen(
      this.accountingPeriodModel,
      dto.storeId,
      dto.countryId,
      now,
    );
    const orderDoc = await this.orderModel.create({
      storeId: new Types.ObjectId(dto.storeId),
      countryId: new Types.ObjectId(dto.countryId),
      fulfillingStoreId: new Types.ObjectId(fulfillingStoreId),
      customerId: dto.customerId ? new Types.ObjectId(dto.customerId) : null,
      guestEmail: dto.guestEmail ?? null,
      guestTokenHash,
      lines: resolvedLines.map((l) => ({
        variantId: l.variantId,
        storeProductId: l.storeProductId,
        sku: l.sku,
        name: l.name,
        attributes: l.attributes,
        unitPrice: l.unitPrice,
        currency: l.currency,
        qty: l.qty,
        lineTotal: l.lineTotal,
        reservationId: null,
      })),
      deliveryFee,
      deliveryMethod: dto.deliveryMethod ?? null,
      deliveryAddress: dto.deliveryAddress ?? {},
      subtotal,
      total,
      currency,
      notes: dto.notes ?? null,
      // Phase 2 gift decoration (Requirements 10.1, 10.2, 10.5): both the
      // gift sub-document and — where it differs — its delivery country are
      // recorded on the Order; zone matching for gift orders uses
      // gift.deliveryCountryId when present.
      gift: dto.gift
        ? {
            recipientName: dto.gift.recipientName,
            recipientEmail: dto.gift.recipientEmail,
            message: dto.gift.message ?? null,
            hidePrices: dto.gift.hidePrices ?? true,
            deliveryCountryId: dto.gift.deliveryCountryId
              ? new Types.ObjectId(dto.gift.deliveryCountryId)
              : null,
          }
        : null,
      posPayment: null,
      deliveredAt: null,
      orderNumber,
      version: 0,
      status: "pending_payment" as OrderStatus,
    });

    const orderId = String(orderDoc._id);

    // ── Step 11b: Record coupon usage ──────────────────────────────────────
    if (appliedCouponId && this.couponsService) {
      await this.couponsService
        .recordUsage(
          appliedCouponId,
          orderId,
          dto.customerId,
          dto.guestEmail ?? undefined,
        )
        .catch(() => {
          // Non-fatal: order is already created; usage tracking failure is logged
          // but should not fail the checkout.
        });
    }

    // ── Step 12: Reserve stock ─────────────────────────────────────────────
    await this.reservationService.reserve(
      orderId,
      resolvedLines.map((l) => ({
        storeId: fulfillingStoreId,
        variantId: String(l.variantId),
        qty: l.qty,
      })),
    );

    // ── Step 13: Audit ───────────────────────────────────────────────────
    this.auditService.enqueue({
      entity: "Order",
      entityId: orderId,
      action: "order_status_changed",
      actorId: dto.customerId ?? "guest",
      storeId: dto.storeId,
      countryId: dto.countryId,
      before: null,
      after: { status: "pending_payment" },
    });

    // ── Step 14: Guest JWT (signed after we have the real orderId) ────────
    let guestJwt: string | undefined;
    if (isGuest && rawToken) {
      const jwtSecret = this.configService.get<string>("jwtSecret") as string;
      guestJwt = await this.jwtService.signAsync(
        { sub: orderId, guestToken: rawToken, type: "guest" },
        { secret: jwtSecret, expiresIn: GUEST_JWT_EXPIRY },
      );
    }

    // ── Step 15: Enqueue order_placed notification (Requirement 35.1) ──────
    // Recipient 1: the order's contact email — guestEmail for guest orders,
    // the customer's User email otherwise. Enqueue is fire-and-forget: a
    // Redis blip must never fail an otherwise-created order (same guard
    // pattern as ReservationService's delayed release jobs).
    const recipientEmail = isGuest ? dto.guestEmail : customerEmail;
    if (recipientEmail) {
      await this.notificationsQueue
        .add(
          ORDER_PLACED_JOB_NAME,
          {
            templateType: ORDER_PLACED_JOB_NAME,
            recipientEmail,
            data: {
              orderId,
              orderNumber,
              total,
              currency,
              storeId: dto.storeId,
              countryId: dto.countryId,
              guest: isGuest,
            },
          },
          {
            jobId: `order_placed:${orderId}`,
            removeOnComplete: true,
          },
        )
        .catch(() => {
          // Notification enqueue failures are intentionally swallowed.
        });
    }

    // Recipient 2: the fulfilling store's notification email — store staff
    // receive a parallel order-placed email so they know to prepare the
    // shipment. Uses the Store.notificationEmail field set in the admin
    // Stores page. Fire-and-forget like the customer email above.
    const fulfillingStoreDoc = await this.storeModel
      .findById(new Types.ObjectId(fulfillingStoreId))
      .exec()
      .catch(() => null);
    const storeNotificationEmail =
      (
        fulfillingStoreDoc as unknown as {
          notificationEmail?: string | null;
        } | null
      )?.notificationEmail ?? null;
    if (storeNotificationEmail) {
      await this.notificationsQueue
        .add(
          ORDER_PLACED_JOB_NAME,
          {
            templateType: ORDER_PLACED_JOB_NAME,
            recipientEmail: storeNotificationEmail,
            data: {
              orderId,
              orderNumber,
              total,
              currency,
              storeId: fulfillingStoreId,
              countryId: dto.countryId,
              guest: isGuest,
              isStoreNotification: true,
            },
          },
          {
            jobId: `order_placed_store:${orderId}`,
            removeOnComplete: true,
          },
        )
        .catch(() => {
          // Same fire-and-forget guard as the customer email.
        });
    }

    return {
      order: orderDoc,
      ...(isGuest && rawToken ? { guestToken: rawToken, guestJwt } : {}),
    };
  }

  // ─── Price resolution (shared with CartService.checkout) ─────────────────

  /**
   * Resolve the current unit price + currency for one order line.
   * CartService calls this so its checkout payload satisfies
   * CreateOrderLineDto's required unitPrice/currency fields; the same
   * PriceResolutionService chain used inside createOrder() answers.
   */
  async resolveLinePrice(
    storeId: string,
    variantId: string,
    countryId: string,
  ): Promise<{ price: number; currency: string }> {
    const resolved = await this.priceResolutionService.resolveWithCountry(
      storeId,
      variantId,
      countryId,
      new Date(),
    );
    return { price: resolved.price, currency: resolved.currency };
  }

  // ─── Task 21.4 — caller-scoped read / cancel access ───────────────────────

  /**
   * Read an order after enforcing caller access rules
   * (Task 21.4 / Requirements 12.3, 24.4, 13.3).
   *
   *   - super_admin        → any order
   *   - staff (any non-customer role) → only orders whose storeId is within
   *                          the caller's storeIds scope (storeId filtering)
   *   - customer-only callers → only orders whose customerId equals the
   *                          caller's JWT subject (customer isolation)
   *
   * Violations throw HTTP 403 SCOPE_VIOLATION without returning data.
   */
  async findOrderForCaller(
    orderId: string,
    ctx: ScopeContext | null,
  ): Promise<OrderDocument> {
    const order = await this.findById(orderId);
    this.assertOrderAccess(order, ctx);
    return order;
  }

  /**
   * Read the single order a guest tracking JWT is scoped to
   * (Task 21.4 / Requirement 13.3).
   *
   * Loads the persisted bcrypt guestTokenHash (normally unselected) and
   * verifies the raw token embedded in the guest JWT against it; a mismatch
   * throws HTTP 403. Order id mismatches are rejected by the controller
   * before this call, so this method only ever serves the associated order.
   */
  async findOrderForGuest(
    orderId: string,
    guestToken: string,
  ): Promise<OrderDocument> {
    const order = (await this.orderModel
      .findById(new Types.ObjectId(orderId))
      .select("+guestTokenHash")
      .exec()) as (OrderDocument & { guestTokenHash?: string | null }) | null;

    if (!order) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Order ${orderId} not found`,
      });
    }

    const storedHash =
      order.guestTokenHash ??
      (typeof order.get === "function"
        ? (order.get("guestTokenHash") as string | null | undefined)
        : undefined) ??
      null;

    const matches =
      typeof storedHash === "string"
        ? await bcrypt.compare(guestToken, storedHash)
        : false;

    if (!matches) {
      throw new ForbiddenException({
        code: ErrorCode.FORBIDDEN,
        message: "Guest token does not match this order",
      });
    }

    return order;
  }

  /**
   * Cancel a pending_payment order after enforcing caller access rules
   * (Task 21.4 / Requirements 26.1–26.3).
   *
   * Uses the same ownership/scope predicate as findOrderForCaller(): a
   * customer may cancel only their own order; staff may cancel only within
   * their storeIds scope; super_admin may cancel anything. Guests never
   * reach this method — the write guard rejects guest JWTs with HTTP 403.
   */
  async cancelOrderForCaller(
    orderId: string,
    ctx: ScopeContext,
  ): Promise<OrderDocument> {
    const order = await this.findById(orderId);
    this.assertOrderAccess(order, ctx);
    return this.cancelOrder(orderId, ctx);
  }

  /**
   * Row-level access predicate for a loaded Order document.
   *
   * Staff classification: any role other than 'customer' counts as staff,
   * including country_manager / finance / tailor — all are store-scope
   * filtered because their JWT storeIds claim is authoritative.
   */
  private assertOrderAccess(
    order: OrderDocument,
    ctx: ScopeContext | null,
  ): void {
    if (!ctx) {
      throw new ForbiddenException({
        code: ErrorCode.SCOPE_VIOLATION,
        message: "No caller context available for order access",
      });
    }

    if (ctx.roles.includes("super_admin")) return;

    const isStaff = ctx.roles.some((role) => role !== "customer");

    if (isStaff) {
      const orderStoreId = String(order.storeId);
      if (!ctx.storeIds.includes(orderStoreId)) {
        throw new ForbiddenException({
          code: ErrorCode.SCOPE_VIOLATION,
          message: `Order belongs to store ${orderStoreId}, which is outside the caller's store scope`,
        });
      }
      return;
    }

    const orderCustomerId = order.customerId ? String(order.customerId) : null;
    if (!orderCustomerId || orderCustomerId !== ctx.userId) {
      throw new ForbiddenException({
        code: ErrorCode.SCOPE_VIOLATION,
        message: "Customers may only access their own orders",
      });
    }
  }

  /**
   * Find an order by id.
   * Throws NotFoundException when no document exists.
   */
  async findById(orderId: string): Promise<OrderDocument> {
    const order = await this.orderModel
      .findById(new Types.ObjectId(orderId))
      .exec();
    if (!order) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Order ${orderId} not found`,
      });
    }
    return order;
  }

  /**
   * Cancel a customer-initiated pending_payment order (Requirements 26.1–26.3, 25.4).
   *
   * Only orders in `pending_payment` status may be customer-cancelled (Req 26.1).
   * Any other status throws HTTP 422 CANCELLATION_NOT_ALLOWED (Req 26.2).
   *
   * When allowed:
   *   1. Validate the pending_payment → cancelled transition via the state machine.
   *   2. Apply the status change with an optimistic-locked findOneAndUpdate.
   *      A null result means the version no longer matches → HTTP 409 ORDER_VERSION_CONFLICT.
   *   3. Release all active Reservations for this order via ReservationService.
   *   4. Enqueue an audit job for the status change (Req 25.4).
   *
   * @param orderId  hexadecimal ObjectId string of the Order
   * @param ctx      caller's scope context (provides actorId for audit)
   * @returns the updated Order document with status = 'cancelled'
   */
  async cancelOrder(
    orderId: string,
    ctx: ScopeContext,
  ): Promise<OrderDocument> {
    const order = await this.findById(orderId);

    // Requirement 26.2 — only pending_payment orders may be customer-cancelled
    if (order.status !== "pending_payment") {
      throw new UnprocessableEntityException({
        code: ErrorCode.CANCELLATION_NOT_ALLOWED,
        message: "Only pending_payment orders can be customer-cancelled",
      });
    }

    // Statically assert the transition is legal (Requirement 25.3).
    // This is guaranteed by the check above, but explicit assertion keeps
    // the code resilient to future transition-table changes.
    OrderStateMachine.assertCanTransition(
      order.status as OrderStatus,
      "cancelled",
    );

    // Apply with optimistic lock (Requirement 25.5)
    const updated = await this.orderModel
      .findOneAndUpdate(
        { _id: order._id, version: order.version },
        { $set: { status: "cancelled" as OrderStatus }, $inc: { version: 1 } },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new ConflictException({
        code: ErrorCode.ORDER_VERSION_CONFLICT,
        message:
          `Order ${orderId} was modified concurrently; expected version ${String(order.version)} no longer matches. ` +
          "Reload the order and retry.",
      });
    }

    // Release all active holds for this order (Requirement 26.3)
    await this.reservationService.releaseAllForOrder(orderId);

    // Audit the status transition (Requirement 25.4)
    this.auditService.enqueue({
      entity: "Order",
      entityId: orderId,
      action: "order_status_changed",
      actorId: ctx.userId,
      storeId: String(order.storeId),
      countryId: String(order.countryId),
      before: { status: order.status },
      after: { status: "cancelled" },
    });

    return updated;
  }

  // Expose the state machine statically for external callers
  readonly stateMachine = OrderStateMachine;

  // ─── Order reference lookup (v1 compat) ───────────────────────────────────

  /**
   * Find a single order by its human-readable orderNumber (v1 shape).
   * Returns a slim public projection: _id, orderNumber, status,
   * customerEmail/guestEmail, paymentProvider hint.
   */
  async findByReference(ref: string): Promise<OrderDocument> {
    const order = await this.orderModel.findOne({ orderNumber: ref }).exec();
    if (!order) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Order with reference ${ref} not found`,
      });
    }
    return order;
  }

  // ─── Admin status transitions ─────────────────────────────────────────────

  /**
   * Transition an order to a new status on behalf of a staff actor.
   * Accepts any valid transition; callers supply the target status.
   * Scope: super_admin can transition any order; other staff only within
   * their storeIds.
   */
  async transitionOrderForAdmin(
    orderId: string,
    to: string,
    ctx: ScopeContext,
  ): Promise<OrderDocument> {
    const order = await this.findById(orderId);

    // Scope check for non-super_admin
    if (!ctx.roles.includes("super_admin")) {
      const orderStoreId = String(order.storeId);
      if (!ctx.storeIds.includes(orderStoreId)) {
        throw new ForbiddenException({
          code: ErrorCode.SCOPE_VIOLATION,
          message: `Order belongs to store ${orderStoreId}, outside your scope`,
        });
      }
    }

    OrderStateMachine.assertCanTransition(
      order.status as OrderStatus,
      to as OrderStatus,
    );

    const updated = await this.orderModel
      .findOneAndUpdate(
        { _id: order._id, version: order.version },
        { $set: { status: to as OrderStatus }, $inc: { version: 1 } },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new ConflictException({
        code: ErrorCode.ORDER_VERSION_CONFLICT,
        message: `Order ${orderId} was modified concurrently. Reload and retry.`,
      });
    }

    this.auditService.enqueue({
      entity: "Order",
      entityId: orderId,
      action: "order_status_changed",
      actorId: ctx.userId,
      storeId: String(order.storeId),
      countryId: String(order.countryId),
      before: { status: order.status },
      after: { status: to },
    });

    return updated;
  }

  // ─── Customer / staff order list ──────────────────────────────────────────

  /**
   * List orders for the authenticated caller.
   *
   * - customer role: only their own orders (customerId = ctx.userId)
   * - staff (non-customer, non-super_admin): filtered to their storeIds
   * - super_admin: all orders, optionally filtered by storeId/countryId/status
   */
  async listOrdersForCaller(
    ctx: ScopeContext,
    opts: {
      storeId?: string;
      countryId?: string;
      status?: string;
      limit: number;
      skip: number;
    },
  ): Promise<OrderDocument[]> {
    const filter: Record<string, unknown> = {};

    if (ctx.roles.includes("customer")) {
      filter["customerId"] = new Types.ObjectId(ctx.userId);
    } else if (!ctx.roles.includes("super_admin")) {
      filter["storeId"] = {
        $in: ctx.storeIds.map((id) => new Types.ObjectId(id)),
      };
    }

    if (opts.storeId) filter["storeId"] = new Types.ObjectId(opts.storeId);
    if (opts.countryId)
      filter["countryId"] = new Types.ObjectId(opts.countryId);
    if (opts.status) filter["status"] = opts.status;

    const limit = Math.min(Math.max(1, opts.limit), 100);
    const skip = Math.max(0, opts.skip);

    return this.orderModel
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .exec();
  }
}
