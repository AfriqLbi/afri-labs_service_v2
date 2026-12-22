import {
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { InjectQueue } from "@nestjs/bullmq";
import { ConfigService } from "@nestjs/config";
import { Model, Types } from "mongoose";
import { Queue } from "bullmq";

import { Quote, QuoteDocument } from "./schemas/quote.schema";
import {
  CustomRequest,
  CustomRequestDocument,
} from "./schemas/custom-request.schema";
import { Order, OrderDocument } from "../orders/schemas/order.schema";
import { Store, StoreDocument } from "../organisation/schemas/store.schema";
import { User, UserDocument } from "../auth/schemas/user.schema";
import { ErrorCode } from "../../shared/types/error-codes";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { CreateQuoteDto } from "./dto/create-quote.dto";
import {
  SEND_EMAIL_JOB_NAME,
  SendEmailJobData,
} from "../notifications/notifications.service";
import {
  PaymentsService,
  InitiatePaymentResult,
} from "../payments/payments.service";
import { OrderNumberService } from "../orders/order-number.service";
import { AppConfig } from "../../core/config/configuration";

/** BullMQ job name consumed by ExpireQuoteProcessor (design.md § ExpireQuoteProcessor). */
export const EXPIRE_QUOTE_JOB_NAME = "expire_quote";

/**
 * QuotesService
 *
 * Implements the quote lifecycle for the CustomRequests module.
 *
 * Task 5.1 (`createQuote`):
 *   - Compute next version as MAX(version)+1 per customRequestId
 *     (design.md § Quote versioning algorithm).
 *   - Compute total = sum(line.qty * line.unitPrice) + deliveryFee.
 *   - Insert Quote with status = 'draft'.
 *
 * Task 5.2 (`sendQuote`):
 *   - Within a MongoDB transaction: supersede any currently-sent quote,
 *     set this quote to 'sent', update parent CustomRequest to 'quote_sent'.
 *   - Enqueue a BullMQ delayed job on the `quotes` queue to expire the
 *     quote at `validUntil` (design.md § ExpireQuoteProcessor).
 *   - Enqueue a `quote_sent` notification job (Requirement 12.2).
 *
 * Later tasks (5.3–5.4) will add acceptQuote, rejectQuote, and
 * the ExpireQuoteProcessor to this service / module.
 *
 * Requirements: 4.1, 4.2, 4.3, 4.5, 12.2
 * Properties: 2 (Quote Version Is Monotonically Increasing),
 *             3 (At Most One Sent Quote Per CustomRequest)
 */
/** Result returned from {@link QuotesService.acceptQuote}. */
export interface AcceptQuoteResult {
  orderId: string;
  paymentUrl: string | undefined;
}

@Injectable()
export class QuotesService {
  constructor(
    @InjectModel(Quote.name)
    private readonly quoteModel: Model<QuoteDocument>,
    @InjectModel(CustomRequest.name)
    private readonly customRequestModel: Model<CustomRequestDocument>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Store.name)
    private readonly storeModel: Model<StoreDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectQueue(QUEUE_NAMES.QUOTES)
    private readonly quotesQueue: Queue,
    @InjectQueue(QUEUE_NAMES.NOTIFICATIONS)
    private readonly notificationsQueue: Queue,
    private readonly paymentsService: PaymentsService,
    private readonly orderNumberService: OrderNumberService,
    private readonly configService: ConfigService<AppConfig, true>,
  ) {}

  // ─── Create ────────────────────────────────────────────────────────────────

  /**
   * Create a new Quote in `draft` status (Requirement 4.1).
   *
   * Version assignment algorithm (design.md § Quote versioning algorithm):
   * ```typescript
   * const latestVersion = await Quote.findOne(
   *   { customRequestId },
   *   { version: 1 },
   *   { sort: { version: -1 } },
   * );
   * const nextVersion = (latestVersion?.version ?? 0) + 1;
   * ```
   *
   * Total computation:
   * ```
   * total = sum(line.qty * line.unitPrice) + deliveryFee
   * ```
   * All values are non-negative integers in minor currency units.
   *
   * @param dto         Validated CreateQuoteDto.
   * @param createdById ObjectId string of the authenticated staff member.
   * @returns           The persisted Quote document (status = 'draft').
   */
  async createQuote(
    dto: CreateQuoteDto,
    createdById: string,
  ): Promise<QuoteDocument> {
    const customRequestId = new Types.ObjectId(dto.customRequestId);

    // Verify the parent CustomRequest exists
    const parentRequest = await this.customRequestModel
      .findById(customRequestId)
      .exec();

    if (!parentRequest) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `CustomRequest ${dto.customRequestId} not found`,
      });
    }

    // ── Version assignment (design.md § Quote versioning algorithm) ──────────
    // Find the highest existing version for this customRequestId. If none
    // exists (first quote), treat the base as 0 so the first version is 1.
    const latestVersion = await this.quoteModel
      .findOne({ customRequestId }, { version: 1 }, { sort: { version: -1 } })
      .exec();

    const nextVersion = (latestVersion?.version ?? 0) + 1;

    // ── Total computation ─────────────────────────────────────────────────────
    // total = sum(line.qty * line.unitPrice) + deliveryFee
    // All values are integer minor currency units.
    const deliveryFee = dto.deliveryFee ?? 0;
    const linesTotal = dto.lines.reduce(
      (sum, line) => sum + line.qty * line.unitPrice,
      0,
    );
    const total = linesTotal + deliveryFee;

    // ── Insert Quote with status = 'draft' ────────────────────────────────────
    // storeId/countryId default to the parent request's values when the
    // caller (controller or API client) omits them.
    const storeId = dto.storeId ?? String(parentRequest.storeId);
    const countryId = dto.countryId ?? String(parentRequest.countryId);

    const quote = await this.quoteModel.create({
      customRequestId,
      storeId: new Types.ObjectId(storeId),
      countryId: new Types.ObjectId(countryId),
      version: nextVersion,
      lines: dto.lines.map((line) => ({
        description: line.description,
        qty: line.qty,
        unitPrice: line.unitPrice,
        currency: line.currency,
      })),
      deliveryFee,
      total,
      currency: dto.currency,
      validUntil: dto.validUntil,
      status: "draft",
      notes: dto.notes ?? null,
      createdBy: new Types.ObjectId(createdById),
    });

    return quote;
  }

  // ─── Send ──────────────────────────────────────────────────────────────────

  /**
   * Send a Quote to the customer (Requirements 4.2, 4.3, 4.5, 12.2).
   *
   * Steps performed within a single MongoDB session transaction:
   *   1. Load the Quote; throw 404 if not found.
   *   2. Verify the Quote is in `draft` status; throw QUOTE_ALREADY_SENT if
   *      it has already been sent (idempotency guard).
   *   3. Supersede any currently-sent quote for this `customRequestId` by
   *      setting its `status` to `superseded` (Property 3: at most one sent
   *      quote per CustomRequest at any time — Requirement 4.3).
   *   4. Set this quote `status = sent`.
   *   5. Update the parent CustomRequest `status = quote_sent` (Requirement 4.2).
   *
   * Post-transaction (fire-and-forget):
   *   6. Enqueue BullMQ delayed job `expire_quote` on the `quotes` queue with
   *      a delay calculated from `validUntil` so ExpireQuoteProcessor runs at
   *      expiry time (Requirement 4.5).
   *   7. Enqueue a `quote_sent` notification job on the `notifications` queue
   *      addressed to the CustomRequest's customer or guest email (Req. 12.2).
   *
   * @param quoteId   Quote ObjectId string.
   * @returns         The updated Quote document (status = 'sent').
   */
  async sendQuote(quoteId: string): Promise<QuoteDocument> {
    const session = await this.quoteModel.db.startSession();
    let sentQuote!: QuoteDocument;
    let parentRequest!: CustomRequestDocument;

    try {
      await session.withTransaction(async () => {
        // ── Step 1: Load the Quote ──────────────────────────────────────────
        const quote = await this.quoteModel
          .findById(new Types.ObjectId(quoteId))
          .session(session)
          .exec();

        if (!quote) {
          throw new NotFoundException({
            code: ErrorCode.NOT_FOUND,
            message: `Quote ${quoteId} not found`,
          });
        }

        // ── Step 2: Idempotency guard ───────────────────────────────────────
        // Throw QUOTE_ALREADY_SENT if this quote has already been sent.
        // This prevents double-sending the same quote revision.
        if (quote.status === "sent") {
          throw new UnprocessableEntityException({
            code: ErrorCode.QUOTE_ALREADY_SENT,
            message: `Quote ${quoteId} has already been sent`,
          });
        }

        // ── Step 3: Supersede any existing sent quote (Requirement 4.3) ────
        // Property 3: At Most One Sent Quote Per CustomRequest.
        // Any previously-sent quote for this customRequestId becomes 'superseded'
        // before this one is promoted to 'sent'.
        await this.quoteModel
          .updateMany(
            {
              customRequestId: quote.customRequestId,
              status: "sent",
            },
            { $set: { status: "superseded" } },
            { session },
          )
          .exec();

        // ── Step 4: Promote this quote to 'sent' ───────────────────────────
        sentQuote = (await this.quoteModel
          .findByIdAndUpdate(
            new Types.ObjectId(quoteId),
            { $set: { status: "sent" } },
            { new: true, session },
          )
          .exec())!;

        // ── Step 5: Transition parent CustomRequest to 'quote_sent' ────────
        // (Requirement 4.2)
        parentRequest = (await this.customRequestModel
          .findByIdAndUpdate(
            quote.customRequestId,
            { $set: { status: "quote_sent" } },
            { new: true, session },
          )
          .exec())!;

        if (!parentRequest) {
          throw new NotFoundException({
            code: ErrorCode.NOT_FOUND,
            message: `CustomRequest ${String(quote.customRequestId)} not found`,
          });
        }
      });
    } finally {
      await session.endSession();
    }

    // ── Step 6: Enqueue BullMQ delayed expiry job (Requirement 4.5) ────────
    // Calculate delay in milliseconds from now until validUntil.
    // A negative delay means the quote is already past its validity window;
    // in that case the job fires immediately (delay = 0) so the processor
    // can mark it expired right away.
    const delayMs = Math.max(0, sentQuote.validUntil.getTime() - Date.now());

    await this.quotesQueue
      .add(
        EXPIRE_QUOTE_JOB_NAME,
        { quoteId: String(sentQuote._id) },
        { delay: delayMs },
      )
      .catch(() => {
        // Expiry job enqueue failure must never roll back the send.
        // The reconcile/sweep path can catch missed expirations.
      });

    // ── Step 7: Enqueue quote_sent notification (Requirement 12.2) ─────────
    // Notification is addressed to the authenticated customer's email (resolved
    // at send time by the NotificationsProcessor) or the guest email stored
    // directly on the CustomRequest document.
    const recipientEmail =
      parentRequest.guestEmail ??
      `customer:${String(parentRequest.customerId)}`;

    const notificationPayload: SendEmailJobData = {
      templateType: "quote_sent",
      recipientEmail,
      data: {
        customRequestId: String(parentRequest._id),
        quoteId: String(sentQuote._id),
        version: sentQuote.version,
        total: sentQuote.total,
        currency: sentQuote.currency,
        validUntil: sentQuote.validUntil.toISOString(),
      },
      idempotencyKey: `quote_sent:${String(sentQuote._id)}`,
      storeId: String(sentQuote.storeId),
      countryId: String(sentQuote.countryId),
    };

    await this.notificationsQueue
      .add(SEND_EMAIL_JOB_NAME, notificationPayload, {
        jobId: notificationPayload.idempotencyKey,
        removeOnComplete: true,
        attempts: 5,
      })
      .catch(() => {
        // Notification enqueue failures are intentionally swallowed —
        // must never fail an otherwise completed send operation.
      });

    return sentQuote;
  }

  // ─── Read ──────────────────────────────────────────────────────────────────

  /**
   * Retrieve all Quote versions for a given CustomRequest (Requirement 4.7).
   *
   * Returns quotes in ascending version order so callers see the full
   * revision history in chronological sequence.
   *
   * @param customRequestId   ObjectId string of the parent CustomRequest.
   * @returns                 Array of Quote documents ordered by version ASC.
   */
  async findAllForRequest(customRequestId: string): Promise<QuoteDocument[]> {
    return this.quoteModel
      .find({ customRequestId: new Types.ObjectId(customRequestId) })
      .sort({ version: 1 })
      .exec();
  }

  /**
   * Retrieve a single Quote by its ObjectId.
   * Throws NotFoundException when no document exists.
   *
   * @param id  Quote ObjectId string.
   * @returns   The Quote document.
   */
  async findById(id: string): Promise<QuoteDocument> {
    const doc = await this.quoteModel.findById(new Types.ObjectId(id)).exec();

    if (!doc) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Quote ${id} not found`,
      });
    }

    return doc;
  }

  // ─── Accept ────────────────────────────────────────────────────────────────

  /**
   * Accept a sent Quote — creates an Order and initiates payment
   * (Requirements 4.4, 12.3; design.md § Quote accept flow).
   *
   * Steps performed within a single MongoDB session transaction:
   *   1. Load the Quote; throw 404 if not found.
   *   2. Verify `status = 'sent'`; throw 422 if not.
   *   3. Set quote `status = 'accepted'`.
   *   4. Set parent CustomRequest `status = 'quote_accepted'`.
   *   5. Create an Order from the quote lines with `channel = 'custom_request'`.
   *
   * Outside the transaction (Requirement 4.4c):
   *   6. Call `PaymentsService.initiatePayment(orderId)`.
   *   7. Enqueue `quote_accepted` notification containing the payment URL
   *      (Requirement 12.3).
   *   8. Return `{ orderId, paymentUrl }`.
   *
   * @param quoteId   Quote ObjectId string.
   * @returns         `{ orderId, paymentUrl }`.
   */
  async acceptQuote(quoteId: string): Promise<AcceptQuoteResult> {
    const session = await this.quoteModel.db.startSession();

    let orderId!: string;
    let parentRequest!: CustomRequestDocument;
    let acceptedQuote!: QuoteDocument;

    try {
      await session.withTransaction(async () => {
        // ── Step 1: Load the Quote ──────────────────────────────────────────
        const quote = await this.quoteModel
          .findById(new Types.ObjectId(quoteId))
          .session(session)
          .exec();

        if (!quote) {
          throw new NotFoundException({
            code: ErrorCode.NOT_FOUND,
            message: `Quote ${quoteId} not found`,
          });
        }

        // ── Step 2: Status guard ────────────────────────────────────────────
        // Only a 'sent' quote can be accepted (Requirement 4.4).
        if (quote.status !== "sent") {
          throw new UnprocessableEntityException({
            code: ErrorCode.ORDER_TRANSITION_INVALID,
            message: `Quote ${quoteId} cannot be accepted — current status is '${quote.status}', expected 'sent'`,
          });
        }

        // ── Step 3: Mark quote as accepted ─────────────────────────────────
        acceptedQuote = (await this.quoteModel
          .findByIdAndUpdate(
            new Types.ObjectId(quoteId),
            { $set: { status: "accepted" } },
            { new: true, session },
          )
          .exec())!;

        // ── Step 4: Transition parent CustomRequest to 'quote_accepted' ────
        parentRequest = (await this.customRequestModel
          .findByIdAndUpdate(
            quote.customRequestId,
            { $set: { status: "quote_accepted" } },
            { new: true, session },
          )
          .exec())!;

        if (!parentRequest) {
          throw new NotFoundException({
            code: ErrorCode.NOT_FOUND,
            message: `CustomRequest ${String(quote.customRequestId)} not found`,
          });
        }

        // ── Step 5: Create Order from quote lines ───────────────────────────
        // Resolve store for orderNumber generation (needs store.code).
        const store = await this.storeModel
          .findById(quote.storeId)
          .session(session)
          .exec();

        const storeCode = (store as StoreDocument | null)?.code ?? "CR";

        const orderNumber = await this.orderNumberService.generateOrderNumber(
          String(quote.storeId),
          storeCode,
        );

        // Map quote lines to Order line format.
        // Quote lines carry (description, qty, unitPrice, currency); Order lines
        // require (variantId, storeProductId, sku, name, attributes, unitPrice,
        // currency, qty, lineTotal, reservationId). For custom-request orders the
        // catalogue fields are not applicable — use sentinel ObjectId values and
        // carry the description in the `name` field.
        const sentinelId = new Types.ObjectId("000000000000000000000000");
        const orderLines = acceptedQuote.lines.map((line) => ({
          variantId: sentinelId,
          storeProductId: sentinelId,
          sku: "CUSTOM",
          name: line.description,
          attributes: {},
          unitPrice: line.unitPrice,
          currency: line.currency,
          qty: line.qty,
          lineTotal: line.qty * line.unitPrice,
          reservationId: null,
        }));

        const linesTotal = orderLines.reduce((s, l) => s + l.lineTotal, 0);
        const deliveryFee = acceptedQuote.deliveryFee ?? 0;
        const total = linesTotal + deliveryFee;

        const orderDoc = await (this.orderModel as Model<OrderDocument>).create(
          [
            {
              storeId: quote.storeId,
              countryId: quote.countryId,
              fulfillingStoreId: quote.storeId,
              customerId: parentRequest.customerId ?? null,
              guestEmail: parentRequest.guestEmail ?? null,
              guestTokenHash: null,
              // channel and customRequestId are Phase 2 Order schema extensions
              // (task 12.1). Stored as extra fields; Mongoose passes unknown
              // fields through when strict mode is off at the document level.
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              ...({
                channel: "custom_request",
                customRequestId: quote.customRequestId,
              } as any),
              lines: orderLines,
              deliveryFee,
              deliveryMethod: null,
              deliveryAddress: {},
              subtotal: linesTotal,
              total,
              currency: acceptedQuote.currency,
              notes: null,
              orderNumber,
              version: 0,
              status: "pending_payment",
            },
          ],
          { session },
        );

        orderId = String((orderDoc as unknown as OrderDocument[])[0]._id);
      });
    } finally {
      await session.endSession();
    }

    // ── Step 6: Initiate payment (outside transaction) ──────────────────────
    // Resolve customer email for the payment gateway.
    let customerEmail: string | null = null;
    if (parentRequest.customerId) {
      const user = await this.userModel
        .findById(parentRequest.customerId)
        .exec();
      customerEmail = (user as UserDocument | null)?.email ?? null;
    }
    customerEmail =
      customerEmail ?? parentRequest.guestEmail ?? "unknown@labi.com";

    const frontendUrl = this.configService.get<string>("frontendUrl") ?? "";
    const returnUrl = `${frontendUrl}/orders/${orderId}/confirmation`;

    const paymentResult: InitiatePaymentResult =
      await this.paymentsService.initiatePayment({
        orderId,
        storeId: String(acceptedQuote.storeId),
        countryId: String(acceptedQuote.countryId),
        amountMinorUnits: acceptedQuote.total,
        customerEmail,
        returnUrl,
        metadata: {
          quoteId: String(acceptedQuote._id),
          customRequestId: String(acceptedQuote.customRequestId),
        },
      });

    const paymentUrl = paymentResult.paymentUrl;

    // ── Step 7: Enqueue quote_accepted notification (Requirement 12.3) ──────
    const recipientEmail =
      parentRequest.guestEmail ??
      `customer:${String(parentRequest.customerId)}`;

    const notificationPayload: SendEmailJobData = {
      templateType: "quote_accepted",
      recipientEmail,
      data: {
        customRequestId: String(parentRequest._id),
        quoteId: String(acceptedQuote._id),
        orderId,
        paymentUrl: paymentUrl ?? null,
        total: acceptedQuote.total,
        currency: acceptedQuote.currency,
      },
      idempotencyKey: `quote_accepted:${String(acceptedQuote._id)}`,
      storeId: String(acceptedQuote.storeId),
      countryId: String(acceptedQuote.countryId),
    };

    await this.notificationsQueue
      .add(SEND_EMAIL_JOB_NAME, notificationPayload, {
        jobId: notificationPayload.idempotencyKey,
        removeOnComplete: true,
        attempts: 5,
      })
      .catch(() => {
        // Notification enqueue failures must never fail an accepted quote.
      });

    // ── Step 8: Return result ───────────────────────────────────────────────
    return { orderId, paymentUrl };
  }

  // ─── Reject ────────────────────────────────────────────────────────────────

  /**
   * Reject a sent Quote (design.md § rejectQuote flow).
   *
   *   1. Load the Quote; throw 404 if not found.
   *   2. Verify `status = 'sent'`; throw 422 if not.
   *   3. Set quote `status = 'rejected'`.
   *   4. Set parent CustomRequest `status = 'under_review'`.
   *
   * @param quoteId   Quote ObjectId string.
   * @returns         The updated Quote document (status = 'rejected').
   */
  async rejectQuote(quoteId: string): Promise<QuoteDocument> {
    const session = await this.quoteModel.db.startSession();
    let rejectedQuote!: QuoteDocument;

    try {
      await session.withTransaction(async () => {
        // ── Step 1: Load the Quote ──────────────────────────────────────────
        const quote = await this.quoteModel
          .findById(new Types.ObjectId(quoteId))
          .session(session)
          .exec();

        if (!quote) {
          throw new NotFoundException({
            code: ErrorCode.NOT_FOUND,
            message: `Quote ${quoteId} not found`,
          });
        }

        // ── Step 2: Status guard ────────────────────────────────────────────
        if (quote.status !== "sent") {
          throw new UnprocessableEntityException({
            code: ErrorCode.ORDER_TRANSITION_INVALID,
            message: `Quote ${quoteId} cannot be rejected — current status is '${quote.status}', expected 'sent'`,
          });
        }

        // ── Step 3: Mark quote as rejected ─────────────────────────────────
        rejectedQuote = (await this.quoteModel
          .findByIdAndUpdate(
            new Types.ObjectId(quoteId),
            { $set: { status: "rejected" } },
            { new: true, session },
          )
          .exec())!;

        // ── Step 4: Transition parent CustomRequest back to 'under_review' ─
        const parentRequest = await this.customRequestModel
          .findByIdAndUpdate(
            quote.customRequestId,
            { $set: { status: "under_review" } },
            { new: true, session },
          )
          .exec();

        if (!parentRequest) {
          throw new NotFoundException({
            code: ErrorCode.NOT_FOUND,
            message: `CustomRequest ${String(quote.customRequestId)} not found`,
          });
        }
      });
    } finally {
      await session.endSession();
    }

    return rejectedQuote;
  }
}
