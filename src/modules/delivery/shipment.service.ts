import {
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { InjectQueue } from "@nestjs/bullmq";
import { Model, Types } from "mongoose";
import { Queue } from "bullmq";
import { v4 as uuidv4 } from "uuid";

import { Shipment, ShipmentDocument } from "./schemas/shipment.schema";
import { CreateShipmentDto } from "./dto/create-shipment.dto";
import { UpdateShipmentStatusDto } from "./dto/update-shipment-status.dto";
import { AddTrackingEventDto } from "./dto/add-tracking-event.dto";
import { Order, OrderDocument } from "../orders/schemas/order.schema";
import { OrderStateMachine } from "../orders/order-state-machine";
import { User, UserDocument } from "../auth/schemas/user.schema";
import { ErrorCode } from "../../shared/types/error-codes";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import {
  SEND_EMAIL_JOB_NAME,
  SendEmailJobData,
} from "../notifications/notifications.service";
import { AuditService } from "../../core/audit/audit.service";

/** BullMQ notification job name for shipment creation (Requirement 12.5). */
export const SHIPMENT_CREATED_JOB_NAME = "shipment_created";

/** BullMQ notification job name for delivery confirmation (Requirement 12.6). */
export const SHIPMENT_DELIVERED_JOB_NAME = "shipment_delivered";

/**
 * ShipmentService
 *
 * Implements Phase 2 shipment lifecycle (design.md § ShipmentService).
 *
 * Task 10.2 (`createShipment`):
 *   1. Verify Order exists and is in `packed` status.
 *      Throws HTTP 422 ORDER_TRANSITION_INVALID via OrderStateMachine if not.
 *   2. Within a single MongoDB session transaction:
 *      a. Create the Shipment document.
 *      b. Transition the Order from `packed` → `shipped` using the
 *         OrderStateMachine transition table (atomic findOneAndUpdate
 *         with optimistic version increment).
 *   3. Outside the transaction (fire-and-forget):
 *      a. Enqueue a `shipment_created` notification job on the
 *         notifications queue (Requirement 12.5).
 *      b. If the Order has a `gift` sub-document, enqueue an additional
 *         notification to `gift.recipientEmail` with `hidePrices` applied
 *         (Requirements 10.3, 12.9).
 *      c. Enqueue an audit job `shipment_created` (Requirement 18.1).
 *
 * Requirements: 7.1, 7.2, 10.3, 12.5
 */
@Injectable()
export class ShipmentService {
  private readonly logger = new Logger(ShipmentService.name);

  constructor(
    @InjectModel(Shipment.name)
    private readonly shipmentModel: Model<ShipmentDocument>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectQueue(QUEUE_NAMES.NOTIFICATIONS)
    private readonly notificationsQueue: Queue,
    private readonly auditService: AuditService,
  ) {}

  // ─── Create Shipment ────────────────────────────────────────────────────────

  /**
   * Create a Shipment and transition the parent Order from `packed` to
   * `shipped` within a single MongoDB session transaction.
   *
   * @param dto   Validated CreateShipmentDto with orderId, deliveryMethodId,
   *              and optional carrier / tracking fields.
   * @returns     The persisted Shipment document.
   *
   * @throws NotFoundException         When the Order does not exist.
   * @throws UnprocessableEntityException  When the Order is not in `packed`
   *                                       status (ORDER_TRANSITION_INVALID).
   */
  async createShipment(dto: CreateShipmentDto): Promise<ShipmentDocument> {
    // ── Step 1: Load Order and verify it is in `packed` status ────────────
    const order = await this.orderModel
      .findById(new Types.ObjectId(dto.orderId))
      .exec();

    if (!order) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Order ${dto.orderId} not found`,
      });
    }

    // assertCanTransition throws BadRequestException (HTTP 400) with code
    // ORDER_TRANSITION_INVALID when packed → shipped is not allowed, which
    // means the order is not in `packed` status.
    // We rethrow as UnprocessableEntityException (HTTP 422) per design.md.
    try {
      OrderStateMachine.assertCanTransition(order.status, "shipped");
    } catch {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `Order ${dto.orderId} must be in 'packed' status to create a shipment; current status is '${order.status}'`,
      });
    }

    // ── Step 2: Transaction — create Shipment + transition Order ──────────
    const session = await this.shipmentModel.db.startSession();
    let shipment!: ShipmentDocument;

    try {
      await session.withTransaction(async () => {
        // 2a. Create the Shipment document.
        const [created] = await this.shipmentModel.create(
          [
            {
              storeId: order.storeId,
              countryId: order.countryId,
              orderId: new Types.ObjectId(dto.orderId),
              deliveryMethodId: new Types.ObjectId(dto.deliveryMethodId),
              carrier: dto.carrier ?? null,
              trackingReference: dto.trackingReference ?? null,
              trackingUrl: dto.trackingUrl ?? null,
              estimatedDeliveryDate: dto.estimatedDeliveryDate
                ? new Date(dto.estimatedDeliveryDate)
                : null,
              events: [],
              proofOfDelivery: null,
              status: "created",
            },
          ],
          { session },
        );

        shipment = created;

        // 2b. Transition Order: packed → shipped (optimistic lock).
        // Order.version is the current expected version read above.
        const updated = await this.orderModel
          .findOneAndUpdate(
            {
              _id: new Types.ObjectId(dto.orderId),
              version: order.version,
            },
            {
              $set: { status: "shipped" },
              $inc: { version: 1 },
            },
            { new: true, session },
          )
          .exec();

        if (!updated) {
          // The order was concurrently modified between our read and this
          // write; abort the transaction so it can be retried by the caller.
          throw new UnprocessableEntityException({
            code: ErrorCode.ORDER_TRANSITION_INVALID,
            message: `Order ${dto.orderId} was modified concurrently; please retry`,
          });
        }
      });
    } finally {
      await session.endSession();
    }

    // ── Step 3: Post-transaction fire-and-forget ───────────────────────────

    // 3a. Enqueue shipment_created notification to the customer / guest.
    this.enqueueShipmentCreatedNotification(order, shipment).catch((err) => {
      this.logger.warn(
        `Failed to enqueue shipment_created notification for order ${dto.orderId}: ${String(err)}`,
      );
    });

    // 3b. Gift notification — additional email to recipient if order has
    //     a gift sub-document (Requirements 10.3, 12.9).
    this.enqueueGiftNotificationIfNeeded(order, shipment).catch((err) => {
      this.logger.warn(
        `Failed to enqueue gift shipment_created notification for order ${dto.orderId}: ${String(err)}`,
      );
    });

    // 3c. Audit job (Requirement 18.1).
    this.auditService.enqueue({
      entity: "Shipment",
      entityId: String((shipment as unknown as { _id: Types.ObjectId })._id),
      action: "shipment_created",
      actorId: "system",
      storeId: String(order.storeId),
      countryId: String(order.countryId),
      after: {
        orderId: dto.orderId,
        status: "created",
      },
    });

    return shipment;
  }

  // ─── Read ──────────────────────────────────────────────────────────────────

  /**
   * Load a single Shipment by its ObjectId string.
   * Throws NotFoundException when no document exists.
   */
  async findById(id: string): Promise<ShipmentDocument> {
    const doc = await this.shipmentModel
      .findById(new Types.ObjectId(id))
      .exec();

    if (!doc) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Shipment ${id} not found`,
      });
    }

    return doc;
  }

  // ─── Update Status (Task 10.3 / Requirement 7.3) ────────────────────────────

  /**
   * Update a Shipment's lifecycle status.
   *
   * The status change is recorded as a tracking event appended to the
   * append-only `events[]` array via `$push` (never `$pull` or document
   * replacement). When the new status is `delivered`, the parent Order is
   * transitioned to `delivered`, its `deliveredAt` anchor is stamped, and a
   * `shipment_delivered` notification is enqueued (Requirement 12.6) — plus
   * a parallel gift-aware notification to `gift.recipientEmail` when the
   * Order carries a `gift` sub-document (Requirements 10.3, 12.9).
   *
   * @param shipmentId  Shipment ObjectId string.
   * @param dto         Validated UpdateShipmentStatusDto.
   * @returns           The updated Shipment document.
   */
  async updateStatus(
    shipmentId: string,
    dto: UpdateShipmentStatusDto,
  ): Promise<ShipmentDocument> {
    const shipment = await this.findById(shipmentId);

    const event = {
      status: dto.status,
      description:
        dto.eventDescription ?? `Shipment status changed to ${dto.status}`,
      timestamp: new Date(),
      location: dto.eventLocation ?? null,
    };

    const $set: Record<string, unknown> = { status: dto.status };
    if (dto.proofOfDelivery !== undefined && dto.proofOfDelivery !== null) {
      $set["proofOfDelivery"] = dto.proofOfDelivery;
    }

    // Append-only ledger write: the event list only ever grows.
    const updated = await this.shipmentModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(shipmentId) },
        { $set, $push: { events: event } },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Shipment ${shipmentId} not found`,
      });
    }

    if (dto.status !== "delivered") {
      return updated;
    }

    // ── Delivered: transition the Order and stamp the return-window anchor ──
    const order = await this.orderModel.findById(shipment.orderId).exec();

    if (!order) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Order ${String(shipment.orderId)} not found for shipment ${shipmentId}`,
      });
    }

    OrderStateMachine.assertCanTransition(order.status, "delivered");

    const transitioned = await this.orderModel
      .findOneAndUpdate(
        { _id: shipment.orderId, version: order.version },
        {
          $set: { status: "delivered", deliveredAt: new Date() },
          $inc: { version: 1 },
        },
        { new: true },
      )
      .exec();

    if (!transitioned) {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `Order ${String(shipment.orderId)} was modified concurrently; please retry`,
      });
    }

    // Fire-and-forget notification enqueues must never fail the status write.
    this.enqueueShipmentDeliveredNotifications(order, updated).catch((err) => {
      this.logger.warn(
        `Failed to enqueue shipment_delivered notification for shipment ${shipmentId}: ${String(err)}`,
      );
    });

    return updated;
  }

  // ─── Append Tracking Event (Task 10.3 / Requirement 7.4) ───────────────────

  /**
   * Append a single tracking event to a Shipment's `events[]` array.
   *
   * Uses `$push` exclusively — no `$pull`, no `$set` of the array itself, no
   * document replacement — so the tracking history remains append-only
   * (Requirement 7.4 / Property 7).
   *
   * @param shipmentId  Shipment ObjectId string.
   * @param dto         Validated AddTrackingEventDto.
   * @returns           The updated Shipment document.
   */
  async addTrackingEvent(
    shipmentId: string,
    dto: AddTrackingEventDto,
  ): Promise<ShipmentDocument> {
    await this.findById(shipmentId);

    const updated = await this.shipmentModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(shipmentId) },
        {
          $push: {
            events: {
              status: dto.status,
              description: dto.description,
              timestamp: new Date(dto.timestamp),
              location: dto.location ?? null,
            },
          },
        },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Shipment ${shipmentId} not found`,
      });
    }

    return updated;
  }

  // ─── Delivered notification helpers (Requirement 12.6, 12.9) ───────────────

  /**
   * Enqueue the `shipment_delivered` notification to the order owner, plus a
   * parallel gift-aware notification to `gift.recipientEmail` when the Order
   * carries a `gift` sub-document (Requirements 10.3, 12.6, 12.9).
   */
  private async enqueueShipmentDeliveredNotifications(
    order: OrderDocument,
    shipment: ShipmentDocument,
  ): Promise<void> {
    const recipientEmail = await this.resolveRecipientEmail(order);

    if (recipientEmail) {
      const payload: SendEmailJobData = {
        templateType: SHIPMENT_DELIVERED_JOB_NAME,
        recipientEmail,
        data: {
          orderId: String(order._id),
          orderNumber: order.orderNumber,
          trackingReference: shipment.trackingReference ?? null,
          trackingUrl: shipment.trackingUrl ?? null,
          hidePrices: false,
        },
        idempotencyKey: `shipment_delivered:${String(shipment._id)}`,
        storeId: String(order.storeId),
        countryId: String(order.countryId),
      };

      await this.notificationsQueue.add(SEND_EMAIL_JOB_NAME, payload, {
        jobId: payload.idempotencyKey,
        removeOnComplete: true,
        removeOnFail: false,
        attempts: 3,
        backoff: { type: "exponential", delay: 1000 },
      });
    }

    const gift = (order as unknown as { gift?: Record<string, unknown> }).gift;

    if (!gift || typeof gift.recipientEmail !== "string") {
      return;
    }

    const hidePrices =
      typeof gift.hidePrices === "boolean" ? gift.hidePrices : true;

    const giftPayload: SendEmailJobData = {
      templateType: SHIPMENT_DELIVERED_JOB_NAME,
      recipientEmail: gift.recipientEmail,
      data: {
        orderId: String(order._id),
        orderNumber: order.orderNumber,
        recipientName:
          typeof gift.recipientName === "string" ? gift.recipientName : null,
        message: typeof gift.message === "string" ? gift.message : null,
        trackingReference: shipment.trackingReference ?? null,
        trackingUrl: shipment.trackingUrl ?? null,
        hidePrices,
      },
      idempotencyKey: `shipment_delivered:gift:${String(shipment._id)}`,
      storeId: String(order.storeId),
      countryId: String(order.countryId),
    };

    await this.notificationsQueue.add(SEND_EMAIL_JOB_NAME, giftPayload, {
      jobId: giftPayload.idempotencyKey,
      removeOnComplete: true,
      removeOnFail: false,
      attempts: 3,
      backoff: { type: "exponential", delay: 1000 },
    });
  }

  // ─── Private helpers ───────────────────────────────────────────────────────

  /**
   * Resolve the recipient email address for the order's customer or guest.
   * Returns null when no email can be determined.
   */
  private async resolveRecipientEmail(
    order: OrderDocument,
  ): Promise<string | null> {
    if (order.guestEmail) return order.guestEmail;

    if (!order.customerId) return null;

    const user = await this.userModel.findById(order.customerId).exec();
    return user?.email ?? null;
  }

  /**
   * Enqueue the standard `shipment_created` notification for the order
   * owner (customer or guest) — Requirement 12.5.
   */
  private async enqueueShipmentCreatedNotification(
    order: OrderDocument,
    shipment: ShipmentDocument,
  ): Promise<void> {
    const recipientEmail = await this.resolveRecipientEmail(order);

    // If no direct email is available (authenticated customer), the
    // notifications processor is responsible for resolving it via customerId.
    // We still enqueue the job so the processor can do so.
    const payload: SendEmailJobData = {
      templateType: SHIPMENT_CREATED_JOB_NAME,
      recipientEmail: recipientEmail ?? "",
      data: {
        orderId: String(order._id),
        orderNumber: order.orderNumber,
        customerId: order.customerId ? String(order.customerId) : null,
        trackingReference:
          (shipment as ShipmentDocument).trackingReference ?? null,
        trackingUrl: (shipment as ShipmentDocument).trackingUrl ?? null,
        estimatedDeliveryDate: (shipment as ShipmentDocument)
          .estimatedDeliveryDate
          ? (shipment as ShipmentDocument).estimatedDeliveryDate!.toISOString()
          : null,
        carrier: (shipment as ShipmentDocument).carrier ?? null,
        hidePrices: false,
      },
      idempotencyKey: `shipment_created:${String((shipment as unknown as { _id: Types.ObjectId })._id)}`,
      storeId: String(order.storeId),
      countryId: String(order.countryId),
    };

    await this.notificationsQueue.add(SEND_EMAIL_JOB_NAME, payload, {
      jobId: payload.idempotencyKey,
      removeOnComplete: true,
      removeOnFail: false,
      attempts: 3,
      backoff: { type: "exponential", delay: 1000 },
    });
  }

  /**
   * If the order has a `gift` sub-document, enqueue an additional
   * `shipment_created` notification addressed to the recipient email,
   * with `hidePrices` applied (Requirements 10.3, 12.9).
   */
  private async enqueueGiftNotificationIfNeeded(
    order: OrderDocument,
    shipment: ShipmentDocument,
  ): Promise<void> {
    // The `gift` field is added in Phase 2 Task 15.1 as an optional
    // sub-document. Access it defensively so this service compiles
    // correctly even before that schema extension is applied.
    const gift = (order as unknown as { gift?: Record<string, unknown> }).gift;

    if (!gift || typeof gift.recipientEmail !== "string") {
      return; // No gift sub-document or no recipient email — nothing to do.
    }

    const recipientEmail = gift.recipientEmail as string;
    const hidePrices =
      typeof gift.hidePrices === "boolean" ? gift.hidePrices : true;

    const payload: SendEmailJobData = {
      templateType: SHIPMENT_CREATED_JOB_NAME,
      recipientEmail,
      data: {
        orderId: String(order._id),
        orderNumber: order.orderNumber,
        recipientName:
          typeof gift.recipientName === "string" ? gift.recipientName : null,
        message: typeof gift.message === "string" ? gift.message : null,
        trackingReference:
          (shipment as ShipmentDocument).trackingReference ?? null,
        trackingUrl: (shipment as ShipmentDocument).trackingUrl ?? null,
        estimatedDeliveryDate: (shipment as ShipmentDocument)
          .estimatedDeliveryDate
          ? (shipment as ShipmentDocument).estimatedDeliveryDate!.toISOString()
          : null,
        carrier: (shipment as ShipmentDocument).carrier ?? null,
        hidePrices,
      },
      idempotencyKey: `shipment_created:gift:${String((shipment as unknown as { _id: Types.ObjectId })._id)}:${uuidv4()}`,
      storeId: String(order.storeId),
      countryId: String(order.countryId),
    };

    await this.notificationsQueue.add(SEND_EMAIL_JOB_NAME, payload, {
      removeOnComplete: true,
      removeOnFail: false,
      attempts: 3,
      backoff: { type: "exponential", delay: 1000 },
    });
  }
}
