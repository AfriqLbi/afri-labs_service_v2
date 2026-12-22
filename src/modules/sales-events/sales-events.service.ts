import {
  ForbiddenException,
  Injectable,
  MethodNotAllowedException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { InjectQueue } from "@nestjs/bullmq";
import { ClientSession, Model, Types } from "mongoose";
import { Queue } from "bullmq";
import { SalesEvent, SalesEventDocument } from "./schemas/sales-event.schema";
import { GiftCard, GiftCardDocument } from "./schemas/gift-card.schema";
import { AuditService } from "../../core/audit/audit.service";
import { ErrorCode } from "../../shared/types/error-codes";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CreateSalesEventDto } from "./dto/create-sales-event.dto";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { START_SALES_EVENT_JOB } from "./processors/start-sales-event.processor";
import { END_SALES_EVENT_JOB } from "./processors/end-sales-event.processor";
import { DiscountCalculatorService } from "./discount-calculator.service";

const EVENT_MANAGER_ROLES = new Set(["super_admin", "country_manager"]);

@Injectable()
export class SalesEventsService {
  constructor(
    @InjectModel(SalesEvent.name)
    private readonly salesEventModel: Model<SalesEventDocument>,
    @InjectModel(GiftCard.name)
    private readonly giftCardModel: Model<GiftCardDocument>,
    @InjectQueue(QUEUE_NAMES.SALES_EVENTS)
    private readonly salesEventsQueue: Queue,
    private readonly discountCalculator: DiscountCalculatorService,
    private readonly auditService: AuditService,
  ) {}

  /** Requirements: 5.1, 5.2, 5.5 */
  async createEvent(dto: CreateSalesEventDto, ctx: ScopeContext): Promise<SalesEventDocument> {
    if (!ctx.roles.some((r) => EVENT_MANAGER_ROLES.has(r))) {
      throw new ForbiddenException({ code: ErrorCode.FORBIDDEN });
    }

    if (dto.startAt >= dto.endAt) {
      throw new UnprocessableEntityException({
        code: ErrorCode.VALIDATION_ERROR,
        message: "startAt must be before endAt",
      });
    }

    const doc = await this.salesEventModel.create({
      companyId: new Types.ObjectId(ctx.companyId),
      countryId: dto.countryId ? new Types.ObjectId(dto.countryId) : null,
      storeIds: (dto.storeIds ?? []).map((s) => new Types.ObjectId(s)),
      name: dto.name,
      description: dto.description ?? null,
      discountRules: dto.discountRules ?? [],
      stackingCap: dto.stackingCap ?? 1,
      startAt: dto.startAt,
      endAt: dto.endAt,
      timezone: dto.timezone,
      status: "scheduled",
    });

    const id = String(doc._id);
    const startDelay = Math.max(0, dto.startAt.getTime() - Date.now());
    const endDelay = Math.max(0, dto.endAt.getTime() - Date.now());

    await this.salesEventsQueue.add(START_SALES_EVENT_JOB, { eventId: id }, { delay: startDelay, jobId: `start:${id}` });
    await this.salesEventsQueue.add(END_SALES_EVENT_JOB, { eventId: id }, { delay: endDelay, jobId: `end:${id}` });

    this.auditService.enqueue({
      entity: "SalesEvent",
      entityId: id,
      action: "sales_event_created",
      actorId: ctx.userId,
      storeId: "",
      countryId: dto.countryId ?? "",
      before: null,
      after: { status: "scheduled" },
    });

    return doc;
  }

  /** Requirements: 5.1, 5.2 */
  async updateEvent(id: string, dto: Partial<CreateSalesEventDto>, ctx: ScopeContext): Promise<SalesEventDocument> {
    if (!ctx.roles.some((r) => EVENT_MANAGER_ROLES.has(r))) {
      throw new ForbiddenException({ code: ErrorCode.FORBIDDEN });
    }

    const doc = await this.findById(id);
    if (!["draft", "scheduled"].includes(doc.status)) {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `Cannot update event with status '${doc.status}'`,
      });
    }

    const updates: Record<string, unknown> = {};
    if (dto.name) updates["name"] = dto.name;
    if (dto.description !== undefined) updates["description"] = dto.description;
    if (dto.discountRules) updates["discountRules"] = dto.discountRules;
    if (dto.stackingCap) updates["stackingCap"] = dto.stackingCap;
    if (dto.timezone) updates["timezone"] = dto.timezone;

    if (dto.startAt || dto.endAt) {
      const newStart = dto.startAt ?? doc.startAt;
      const newEnd = dto.endAt ?? doc.endAt;
      if (newStart >= newEnd) {
        throw new UnprocessableEntityException({ code: ErrorCode.VALIDATION_ERROR, message: "startAt must be before endAt" });
      }
      updates["startAt"] = newStart;
      updates["endAt"] = newEnd;

      // Replace delayed jobs
      await this.salesEventsQueue.remove(`start:${id}`).catch(() => {});
      await this.salesEventsQueue.remove(`end:${id}`).catch(() => {});
      await this.salesEventsQueue.add(START_SALES_EVENT_JOB, { eventId: id }, { delay: Math.max(0, newStart.getTime() - Date.now()), jobId: `start:${id}` });
      await this.salesEventsQueue.add(END_SALES_EVENT_JOB, { eventId: id }, { delay: Math.max(0, newEnd.getTime() - Date.now()), jobId: `end:${id}` });
    }

    return (await this.salesEventModel.findByIdAndUpdate(id, { $set: updates }, { new: true }).exec())!;
  }

  async cancelEvent(id: string, ctx: ScopeContext): Promise<SalesEventDocument> {
    if (!ctx.roles.includes("super_admin")) {
      throw new ForbiddenException({ code: ErrorCode.FORBIDDEN });
    }
    return (await this.salesEventModel.findByIdAndUpdate(id, { $set: { status: "cancelled" } }, { new: true }).exec())!;
  }

  /**
   * Coupon validation and atomic redemption (Requirement 5.5).
   * Returns the matching rule index or throws.
   */
  async validateAndApplyCoupon(
    eventId: string,
    couponCode: string,
    customerId: string,
    session?: ClientSession,
  ): Promise<{ ruleIndex: number }> {
    const event = await this.findById(eventId);
    const ruleIndex = event.discountRules.findIndex(
      (r) => r.couponCode === couponCode,
    );

    if (ruleIndex === -1) {
      throw new UnprocessableEntityException({ code: ErrorCode.COUPON_INVALID, message: "Invalid coupon code" });
    }

    const rule = event.discountRules[ruleIndex];

    if (rule.maxRedemptions !== null && rule.redemptionCount >= rule.maxRedemptions) {
      throw new UnprocessableEntityException({ code: ErrorCode.COUPON_EXHAUSTED, message: "Coupon has reached its redemption limit" });
    }

    // Atomic increment guarded by the max redemptions cap
    const updated = await this.salesEventModel
      .findOneAndUpdate(
        {
          _id: new Types.ObjectId(eventId),
          [`discountRules.${ruleIndex}.maxRedemptions`]: rule.maxRedemptions !== null
            ? { $gt: (this.salesEventModel as unknown as { db: unknown }) && rule.redemptionCount }
            : { $exists: true },
        },
        { $inc: { [`discountRules.${ruleIndex}.redemptionCount`]: 1 } },
        { new: true, session },
      )
      .exec();

    if (!updated && rule.maxRedemptions !== null) {
      throw new UnprocessableEntityException({ code: ErrorCode.COUPON_EXHAUSTED, message: "Coupon exhausted" });
    }

    return { ruleIndex };
  }

  /**
   * Resolve the best discounted price for a variant from live sales events.
   * Used by PriceResolutionService (Algorithm §7). Requirements: 5.4
   */
  async resolveEventDiscount(
    storeId: string,
    variantId: string,
    basePrice: number,
    countryId: string,
    timestamp: Date,
  ): Promise<number | null> {
    const events = await this.salesEventModel
      .find({
        status: "live",
        startAt: { $lte: timestamp },
        endAt: { $gte: timestamp },
        $or: [
          { countryId: null },
          { countryId: new Types.ObjectId(countryId) },
          { storeIds: new Types.ObjectId(storeId) },
        ],
      })
      .exec();

    if (!events.length) return null;

    let best: number | null = null;
    for (const event of events) {
      const matchingRules = event.discountRules.filter(
        (r) =>
          r.type !== "coupon" &&
          (r.appliesTo === "all" ||
            (r.appliesTo === "variants" && r.targetIds.includes(variantId))),
      );
      if (!matchingRules.length) continue;

      const floorPrices = matchingRules
        .map((r) => r.floorPrice)
        .filter((f): f is number => f !== null);
      const floorPrice = floorPrices.length ? Math.min(...floorPrices) : null;

      const discounted = this.discountCalculator.applyRules(
        basePrice,
        matchingRules as Parameters<typeof this.discountCalculator.applyRules>[1],
        floorPrice,
        event.stackingCap,
      );

      if (best === null || discounted < best) best = discounted;
    }

    return best;
  }

  async findAll(query: { status?: string }, ctx: ScopeContext) {
    const filter: Record<string, unknown> = {};
    if (query.status) filter["status"] = query.status;
    if (!ctx.roles.includes("super_admin")) {
      filter["companyId"] = new Types.ObjectId(ctx.companyId);
    }
    return this.salesEventModel.find(filter).sort({ startAt: -1 }).exec();
  }

  async findById(id: string): Promise<SalesEventDocument> {
    const doc = await this.salesEventModel.findById(id).exec();
    if (!doc) throw new NotFoundException({ code: ErrorCode.NOT_FOUND });
    return doc;
  }

  delete(): never {
    throw new MethodNotAllowedException("Sales events cannot be deleted");
  }
}
