import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { Model, Types } from "mongoose";
import { PaymentProvider, VerifyResult } from "./payment-provider.interface";
import {
  PAYMENT_PROVIDER_REGISTRY,
  PaymentProviderRegistry,
} from "./payment-provider.registry";
import {
  Payment,
  PaymentDocument,
  PaymentStatus,
} from "./schemas/payment.schema";
import {
  Country,
  CountryDocument,
} from "../organisation/schemas/country.schema";
import { Order, OrderDocument } from "../orders/schemas/order.schema";
import { User, UserDocument } from "../auth/schemas/user.schema";
import { AccountingPeriod } from "../accounting/schemas/accounting-period.schema";
import { assertPeriodOpen } from "../accounting/utils/period-close-lock";
import { ErrorCode } from "../../shared/types/error-codes";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { AuditService } from "../../core/audit/audit.service";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

/**
 * Minimal country shape required for gateway selection.
 * Full Country schema fields are added in later tasks; this keeps
 * PaymentsService decoupled from the OrganisationModule schema type.
 */
export type ProviderLookupCountry = {
  gatewayPriority?: string[];
};

/** Input for {@link PaymentsService.refund}. */
export interface RefundInput {
  /** MongoDB Payment document ID */
  paymentId: string;
  /** Amount to refund in minor currency units; must be a non-negative integer. */
  amountMinorUnits: number;
  /** Reason text stored on the refund sub-document and in audit log. */
  reason?: string;
}

/** Result returned from a successful refund operation. */
export interface RefundResult {
  /** Updated Payment document with the new refund sub-document appended. */
  payment: PaymentDocument;
  /** Gateway reference returned by the provider for the refund. */
  refundReference: string;
  /** Provider-reported refund status (succeeded | pending). */
  refundStatus: "succeeded" | "pending";
}

/**
 * Input for {@link PaymentsService.initiatePayment}.
 * All monetary values are non-negative integers in minor currency units.
 */
export interface InitiatePaymentInput {
  orderId: string;
  storeId: string;
  countryId: string;
  amountMinorUnits: number;
  customerEmail: string;
  returnUrl: string;
  metadata?: Record<string, string>;
}

/** Result of a successful payment initiation. */
export interface InitiatePaymentResult {
  payment: PaymentDocument;
  paymentUrl?: string;
  clientSecret?: string;
}

/** Coerce a string id to a MongoDB ObjectId where possible. */
function toObjectId(value: string): Types.ObjectId {
  return Types.ObjectId.isValid(value)
    ? new Types.ObjectId(value)
    : (value as unknown as Types.ObjectId);
}

/** True when the error is a MongoDB duplicate-key failure (unique index). */
function isDuplicateKeyError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const candidate = err as { code?: unknown; message?: unknown };
  if (candidate.code === 11000) return true;
  return (
    typeof candidate.message === "string" &&
    candidate.message.includes("E11000")
  );
}

/**
 * Core payments service.
 *
 * Task 22.5 — wires the provider registry and exposes gateway selection.
 * Task 23.2 — initiates a payment with the country's first-priority gateway,
 * persists the Payment document, and returns the redirect URL or the Stripe
 * client secret. Webhook ingestion, status verification, reconciliation, and
 * refunds are implemented by later tasks (23.3–23.7, 24.x).
 * Task 24.1 — implements refund(): role-gated, calls provider.refund(),
 * appends a refund sub-document, updates Payment status, enqueues
 * refund_issued notification and audit jobs.
 *
 * Validates: Requirements 28.3, 28.4, 29.4, 33.1, 33.2, 33.3, 33.4, 5.5
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    @Inject(PAYMENT_PROVIDER_REGISTRY)
    private readonly registry: PaymentProviderRegistry,
    @InjectModel(Payment.name)
    private readonly paymentModel: Model<PaymentDocument>,
    @InjectModel(Country.name)
    private readonly countryModel: Model<CountryDocument>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(AccountingPeriod.name)
    private readonly accountingPeriodModel: Model<any>,
    private readonly auditService: AuditService,
    @InjectQueue(QUEUE_NAMES.NOTIFICATIONS)
    private readonly notificationsQueue: Queue,
  ) {}

  /** Resolve a registered provider by gateway name; 422 when unknown. */
  resolveProviderByName(name: string): PaymentProvider {
    const provider = this.registry.get(name);
    if (!provider) {
      throw new UnprocessableEntityException(
        `Unknown payment gateway: "${name}". Supported gateways: ${[...this.registry.keys()].join(", ")}`,
      );
    }
    return provider;
  }

  /**
   * Returns the first-priority payment provider for the given country.
   *
   * @throws {UnprocessableEntityException} when `gatewayPriority` is absent,
   *   empty, or references a gateway name not present in the registry.
   */
  getProviderForCountry(country: ProviderLookupCountry): PaymentProvider {
    const name = country.gatewayPriority?.[0];

    if (!name) {
      throw new UnprocessableEntityException(
        "Country has no configured payment gateway (gatewayPriority is empty or missing)",
      );
    }

    const provider = this.registry.get(name);

    if (!provider) {
      throw new UnprocessableEntityException(
        `Unknown payment gateway: "${name}". Supported gateways: ${[...this.registry.keys()].join(", ")}`,
      );
    }

    return provider;
  }

  /**
   * Initiates a payment for an order using the country's first-priority
   * gateway, persists the Payment document, and returns the redirect URL
   * (Paystack / Flutterwave) or the Stripe client secret.
   *
   * Persistence is tolerant of duplicate-key races on the unique
   * `idempotencyKey` / `reference` indexes: if a webhook or concurrent
   * initiation already created the document, the existing Payment is
   * re-fetched and returned instead of failing the request.
   *
   * Validates: Requirement 29.4
   */
  async initiatePayment(
    input: InitiatePaymentInput,
    providerName?: string,
  ): Promise<InitiatePaymentResult> {
    const country = await this.countryModel.findById(input.countryId).exec();
    if (!country) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Country not found: ${input.countryId}`,
      });
    }

    const provider = providerName
      ? this.resolveProviderByName(providerName)
      : this.getProviderForCountry(country);

    const result = await provider.initiate({
      orderId: input.orderId,
      amountMinorUnits: input.amountMinorUnits,
      currency: country.currency,
      customerEmail: input.customerEmail,
      returnUrl: input.returnUrl,
      metadata: input.metadata ?? {},
    });

    const paymentDoc = {
      orderId: toObjectId(input.orderId),
      storeId: toObjectId(input.storeId),
      countryId: toObjectId(input.countryId),
      provider: provider.name,
      reference: result.reference,
      amountMinorUnits: input.amountMinorUnits,
      currency: country.currency,
      status: "initiated" as PaymentStatus,
      idempotencyKey: result.reference,
    };

    let payment: PaymentDocument | null = null;
    try {
      // Phase 4: period-close lock at the service layer (Requirement 50.3)
      await assertPeriodOpen(
        this.accountingPeriodModel,
        input.storeId,
        input.countryId,
        new Date(),
      );
      payment = await this.paymentModel.create(paymentDoc);
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const existing =
          (await this.paymentModel
            .findOne({ idempotencyKey: result.reference })
            .exec()) ??
          (await this.paymentModel
            .findOne({ reference: result.reference })
            .exec());
        if (existing) {
          payment = existing;
        }
      }
      if (!payment) throw err;
    }

    return {
      payment,
      paymentUrl: result.paymentUrl,
      clientSecret: result.clientSecret,
    };
  }

  /**
   * Read-only payment status verification (Task 23.5).
   *
   * Loads the Payment by gateway reference and its parent Order, enforces
   * caller access (order owner or in-scope staff), then delegates to the
   * recorded provider's `verify()` — a pure gateway read. The Payment
   * document is NEVER mutated here; status transitions belong exclusively
   * to the webhook / reconcile pipelines (Requirement 31.1).
   *
   * Returns the provider VerifyResult plus the locally persisted
   * `paymentStatus` snapshot so callers can compare gateway truth against
   * the recorded state (Requirements 31.1–31.3).
   */
  async getPaymentStatus(
    reference: string,
    ctx: ScopeContext | null,
  ): Promise<VerifyResult & { paymentStatus: PaymentStatus }> {
    const payment = await this.paymentModel.findOne({ reference }).exec();
    if (!payment) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Payment not found for reference: ${reference}`,
      });
    }

    const order = await this.orderModel.findById(payment.orderId).exec();
    if (!order) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Order not found for payment reference: ${reference}`,
      });
    }

    // Unauthenticated callers (guests arriving from the payment gateway
    // redirect) are allowed to read status — the reference itself is the
    // unguessable credential. Authenticated callers are still scope-checked.
    if (ctx) {
      this.assertPaymentAccess(payment, order, ctx);
    }

    const provider = this.registry.get(String(payment.provider));
    if (!provider) {
      throw new UnprocessableEntityException(
        `Unknown payment provider recorded on payment: "${String(payment.provider)}"`,
      );
    }

    const verifyResult = await provider.verify(reference);

    // Read-only: never findOneAndUpdate / updateOne / save here.
    return { ...verifyResult, paymentStatus: payment.status };
  }

  /**
   * Issue a full or partial refund for a payment (Requirement 33.1–33.4).
   *
   * Steps:
   * 1. Load the Payment document by ID; 404 if not found.
   * 2. Scope check: super_admin OR payment.storeId in ctx.storeIds; 403 otherwise.
   * 3. Validate amountMinorUnits > 0; 400 if not.
   * 4. Validate Payment status is `succeeded` or `partially_refunded`; 422 if not.
   * 5. Resolve provider via getProviderForCountry() using payment.countryId.
   * 6. Call provider.refund(reference, amountMinorUnits, reason).
   * 7. Compute new status and persist refund sub-doc atomically.
   * 8. Enqueue audit and notification jobs (fire-and-forget).
   *
   * Validates: Requirements 33.1, 33.2, 33.3, 33.4, 5.5
   */
  async refund(input: RefundInput, ctx: ScopeContext): Promise<RefundResult> {
    // ── 1. Load Payment ────────────────────────────────────────────────────
    const payment = await this.paymentModel.findById(input.paymentId).exec();
    if (!payment) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Payment not found: ${input.paymentId}`,
      });
    }

    // ── 2. Scope check: super_admin OR payment.storeId in ctx.storeIds ────
    const isSuperAdmin = ctx.roles.includes("super_admin");
    if (!isSuperAdmin) {
      const scopedStoreIds = ctx.storeIds.map((id) => String(id));
      if (!scopedStoreIds.includes(String(payment.storeId))) {
        throw new ForbiddenException({
          code: ErrorCode.SCOPE_VIOLATION,
          message: "Caller's store scope does not include this payment's store",
        });
      }
    }

    // ── 3. Validate amount > 0 ─────────────────────────────────────────────
    if (input.amountMinorUnits <= 0) {
      throw new BadRequestException({
        code: ErrorCode.VALIDATION_ERROR,
        message: "amountMinorUnits must be greater than zero",
      });
    }

    // ── 4. Validate Payment status ─────────────────────────────────────────
    const refundableStatuses: PaymentStatus[] = [
      "succeeded",
      "partially_refunded",
    ];
    if (!refundableStatuses.includes(payment.status)) {
      throw new UnprocessableEntityException({
        code: ErrorCode.CONFLICT,
        message: `Payment status '${payment.status}' is not eligible for refund; must be 'succeeded' or 'partially_refunded'`,
      });
    }

    // ── 5. Resolve provider via getProviderForCountry() ───────────────────
    const country = await this.countryModel.findById(payment.countryId).exec();
    if (!country) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Country not found for payment: ${String(payment.countryId)}`,
      });
    }
    const provider = this.getProviderForCountry(country);

    // ── 6. Call provider.refund() ──────────────────────────────────────────
    const { refundReference: refundId, status: refundStatus } =
      await provider.refund(
        payment.reference,
        input.amountMinorUnits,
        input.reason,
      );

    // ── 7. Persist refund sub-document and compute new status ─────────────
    const refundEntry = {
      refundId,
      amountMinorUnits: input.amountMinorUnits,
      reason: input.reason,
      status: refundStatus,
      refundedAt: new Date(),
    };

    // Sum prior refunds + this refund to determine overall payment status.
    const previousRefundTotal = (payment.refunds ?? []).reduce(
      (sum, r) => sum + (r.amountMinorUnits ?? 0),
      0,
    );
    const totalRefunded = previousRefundTotal + input.amountMinorUnits;
    const newStatus: PaymentStatus =
      totalRefunded >= payment.amountMinorUnits
        ? "refunded"
        : "partially_refunded";

    const updatedPayment = await this.paymentModel
      .findByIdAndUpdate(
        input.paymentId,
        {
          $push: { refunds: refundEntry },
          $set: { status: newStatus },
        },
        { new: true },
      )
      .exec();

    if (!updatedPayment) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Payment disappeared during refund: ${input.paymentId}`,
      });
    }

    // ── 8a. Notify: enqueue refund_issued email (fire-and-forget) ─────────
    const order = await this.orderModel.findById(payment.orderId).exec();

    this.enqueueRefundNotification(updatedPayment, order, refundId).catch(
      () => {
        // Notification failures never surface to the caller.
      },
    );

    // ── 8b. Audit: enqueue refund_issued entry (Requirement 5.5, 33.4) ────
    const paymentDocId = String(
      (updatedPayment as unknown as { _id: Types.ObjectId })._id,
    );
    this.auditService.enqueue({
      entity: "Payment",
      entityId: paymentDocId,
      action: "refund_issued",
      actorId: ctx.userId,
      storeId: String(payment.storeId),
      countryId: String(payment.countryId),
      before: { status: payment.status },
      after: {
        status: newStatus,
        refundId,
        amountMinorUnits: input.amountMinorUnits,
      },
    });

    return {
      payment: updatedPayment,
      refundReference: refundId,
      refundStatus,
    };
  }

  /** Resolve the recipient email from an order (registered user or guest). */
  private async resolveRecipientEmail(
    order: OrderDocument | null,
  ): Promise<string | null> {
    if (!order) return null;
    if (order.guestEmail) return order.guestEmail;

    const customerId = order.customerId;
    if (!customerId) return null;

    const user = await this.userModel.findById(customerId).exec();
    return user?.email ?? null;
  }

  /** Fire-and-forget notification enqueue for a refund_issued event. */
  private async enqueueRefundNotification(
    payment: PaymentDocument,
    order: OrderDocument | null,
    refundReference: string,
  ): Promise<void> {
    const orderId = String(payment.orderId);
    const recipientEmail = await this.resolveRecipientEmail(order);

    if (!recipientEmail) {
      this.logger.warn(
        `No recipient email resolved for refund_issued notification for order ${orderId} — skipping enqueue`,
      );
      return;
    }

    await this.notificationsQueue
      .add(
        "refund_issued",
        {
          templateType: "refund_issued",
          recipientEmail,
          data: {
            orderId,
            orderNumber: order?.orderNumber ?? null,
            reference: payment.reference,
            refundReference,
            amountMinorUnits: payment.amountMinorUnits,
            currency: payment.currency,
          },
          idempotencyKey: `refund_issued:${refundReference}`,
        },
        {
          jobId: `refund_issued:${refundReference}`,
          removeOnComplete: true,
          attempts: 5,
        },
      )
      .catch(() => {
        // Intentionally swallowed — notification failures must never fail the refund.
      });
  }

  /**
   * Access gate mirroring OrdersService scope semantics:
   *   super_admin → always allowed;
   *   any staff role (non-customer) → order.storeId must be in ctx.storeIds;
   *   customer-only callers → order.customerId must match ctx.userId.
   * Violations surface as HTTP 403 with SCOPE_VIOLATION (Requirement 31.2).
   */
  private assertPaymentAccess(
    _payment: PaymentDocument,
    order: OrderDocument,
    ctx: ScopeContext,
  ): void {
    if (ctx.roles.includes("super_admin")) {
      return;
    }

    const isStaff = ctx.roles.some((role) => role !== "customer");
    if (isStaff) {
      const scopedStoreIds = ctx.storeIds.map((id) => String(id));
      if (!scopedStoreIds.includes(String(order.storeId))) {
        throw new ForbiddenException({
          code: ErrorCode.SCOPE_VIOLATION,
          message: "Caller's store scope does not include this payment's order",
        });
      }
      return;
    }

    if (String(order.customerId ?? "") !== String(ctx.userId)) {
      throw new ForbiddenException({
        code: ErrorCode.SCOPE_VIOLATION,
        message: "Only the order owner may view this payment status",
      });
    }
  }
}
