import {
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Coupon, CouponDocument } from "./schemas/coupon.schema";
import { CouponUsage, CouponUsageDocument } from "./schemas/coupon-usage.schema";
import { CreateCouponDto } from "./dto/create-coupon.dto";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { ErrorCode } from "../../shared/types/error-codes";

export interface CouponValidationResult {
  coupon: CouponDocument;
  /** Discount amount in minor currency units to subtract from the order total. */
  discountMinorUnits: number;
  /** True when discountType is free_delivery — the caller should zero out deliveryFee. */
  isFreeDelivery: boolean;
}

/**
 * CouponsService — coupon CRUD and validation at checkout.
 *
 * validate() is called by OrdersService before persisting the order:
 *   1. Finds the coupon by code + companyId (resolved from countryId → store → company)
 *   2. Checks isActive, date window, and maxUses
 *   3. Checks per-customer usage
 *   4. Returns the discount amount without writing anything (write happens in recordUsage)
 *
 * recordUsage() increments usedCount and writes a CouponUsage document.
 * It is called AFTER the order is successfully persisted so a failed order
 * does not consume a use.
 */
@Injectable()
export class CouponsService {
  constructor(
    @InjectModel(Coupon.name)
    private readonly couponModel: Model<CouponDocument>,
    @InjectModel(CouponUsage.name)
    private readonly couponUsageModel: Model<CouponUsageDocument>,
  ) {}

  // ─── CRUD ────────────────────────────────────────────────────────────────

  async create(dto: CreateCouponDto, _ctx: ScopeContext): Promise<CouponDocument> {
    return this.couponModel.create({
      companyId: new Types.ObjectId(dto.companyId),
      countryId: dto.countryId ? new Types.ObjectId(dto.countryId) : null,
      storeId: dto.storeId ? new Types.ObjectId(dto.storeId) : null,
      code: dto.code.trim().toUpperCase(),
      discountType: dto.discountType,
      value: dto.value,
      minimumOrderValue: dto.minimumOrderValue ?? 0,
      maxUses: dto.maxUses ?? null,
      maxUsesPerCustomer: dto.maxUsesPerCustomer ?? 1,
      startsAt: dto.startsAt ? new Date(dto.startsAt) : null,
      expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
      isActive: dto.isActive !== false,
    });
  }

  async findByCode(code: string, companyId: string): Promise<CouponDocument | null> {
    return this.couponModel.findOne({
      code: code.trim().toUpperCase(),
      companyId: new Types.ObjectId(companyId),
    }).exec();
  }

  async findAll(companyId: string): Promise<CouponDocument[]> {
    return this.couponModel.find({ companyId: new Types.ObjectId(companyId) }).exec();
  }

  async update(id: string, updates: Partial<CreateCouponDto>): Promise<CouponDocument> {
    const doc = await this.couponModel.findByIdAndUpdate(
      id,
      { $set: updates },
      { new: true },
    ).exec();
    if (!doc) throw new NotFoundException({ code: ErrorCode.NOT_FOUND, message: "Coupon not found" });
    return doc;
  }

  // ─── Validation (read-only, called before order creation) ────────────────

  /**
   * Validate a coupon code against the order context.
   * Returns the computed discount WITHOUT writing anything.
   * Throws UnprocessableEntityException on any failure.
   */
  async validate(
    code: string,
    companyId: string,
    opts: {
      countryId?: string;
      storeId?: string;
      subtotalMinorUnits: number;
      customerId?: string;
      guestEmail?: string;
    },
  ): Promise<CouponValidationResult> {
    const coupon = await this.couponModel.findOne({
      code: code.trim().toUpperCase(),
      companyId: new Types.ObjectId(companyId),
    }).exec();

    if (!coupon || !coupon.isActive) {
      throw new UnprocessableEntityException({
        code: ErrorCode.COUPON_INVALID,
        message: `Coupon code "${code}" is not valid`,
      });
    }

    const now = new Date();

    if (coupon.startsAt && now < coupon.startsAt) {
      throw new UnprocessableEntityException({
        code: ErrorCode.COUPON_INVALID,
        message: `Coupon code "${code}" is not yet active`,
      });
    }

    if (coupon.expiresAt && now > coupon.expiresAt) {
      throw new UnprocessableEntityException({
        code: ErrorCode.COUPON_INVALID,
        message: `Coupon code "${code}" has expired`,
      });
    }

    // Country/store restriction check
    if (coupon.countryId && opts.countryId && String(coupon.countryId) !== opts.countryId) {
      throw new UnprocessableEntityException({
        code: ErrorCode.COUPON_INVALID,
        message: `Coupon code "${code}" is not valid for this country`,
      });
    }
    if (coupon.storeId && opts.storeId && String(coupon.storeId) !== opts.storeId) {
      throw new UnprocessableEntityException({
        code: ErrorCode.COUPON_INVALID,
        message: `Coupon code "${code}" is not valid for this store`,
      });
    }

    // Global usage cap
    if (coupon.maxUses !== null && coupon.usedCount >= coupon.maxUses) {
      throw new UnprocessableEntityException({
        code: ErrorCode.COUPON_EXHAUSTED,
        message: `Coupon code "${code}" has reached its maximum number of uses`,
      });
    }

    // Minimum order value
    if (opts.subtotalMinorUnits < coupon.minimumOrderValue) {
      throw new UnprocessableEntityException({
        code: ErrorCode.COUPON_INVALID,
        message: `Order subtotal is below the minimum required for coupon "${code}"`,
      });
    }

    // Per-customer usage check
    if (coupon.maxUsesPerCustomer !== null) {
      const usageFilter: Record<string, unknown> = { couponId: coupon._id };
      if (opts.customerId) {
        usageFilter["customerId"] = new Types.ObjectId(opts.customerId);
      } else if (opts.guestEmail) {
        usageFilter["guestEmail"] = opts.guestEmail.toLowerCase();
      }

      const usageCount = await this.couponUsageModel.countDocuments(usageFilter).exec();
      if (usageCount >= coupon.maxUsesPerCustomer) {
        throw new UnprocessableEntityException({
          code: ErrorCode.COUPON_EXHAUSTED,
          message: `You have already used coupon "${code}" the maximum number of times`,
        });
      }
    }

    // Compute discount
    let discountMinorUnits = 0;
    let isFreeDelivery = false;

    switch (coupon.discountType) {
      case "percent":
        discountMinorUnits = Math.round((opts.subtotalMinorUnits * coupon.value) / 10000);
        break;
      case "fixed":
        discountMinorUnits = Math.min(coupon.value, opts.subtotalMinorUnits);
        break;
      case "free_delivery":
        isFreeDelivery = true;
        discountMinorUnits = 0;
        break;
    }

    return { coupon, discountMinorUnits, isFreeDelivery };
  }

  // ─── Record usage (called AFTER successful order creation) ───────────────

  async recordUsage(
    couponId: string,
    orderId: string,
    customerId?: string,
    guestEmail?: string,
  ): Promise<void> {
    // Atomic increment on usedCount
    await this.couponModel.findByIdAndUpdate(
      couponId,
      { $inc: { usedCount: 1 } },
    ).exec();

    await this.couponUsageModel.create({
      couponId: new Types.ObjectId(couponId),
      orderId: new Types.ObjectId(orderId),
      customerId: customerId ? new Types.ObjectId(customerId) : null,
      guestEmail: guestEmail ? guestEmail.toLowerCase() : null,
    });
  }
}
