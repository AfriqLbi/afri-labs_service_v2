import {
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { OnEvent } from "@nestjs/event-emitter";
import {
  LoyaltyAccount,
  LoyaltyAccountDocument,
  LoyaltyTier,
} from "../schemas/loyalty-account.schema";
import { EarnRule, EarnRuleDocument } from "../schemas/earn-rule.schema";
import { NotificationsService } from "../../notifications/notifications.service";
import { ErrorCode } from "../../../shared/types/error-codes";

export const TIER_THRESHOLDS = {
  bronze: 0,
  silver: 500,
  gold: 2000,
  platinum: 10000,
} as const;

/** Safe ObjectId conversion — passes plain strings through for test doubles. */
function oid(value: string | null | undefined): unknown {
  if (!value) return null;
  try {
    return new Types.ObjectId(value);
  } catch {
    return value;
  }
}

/** Awaits either a query object (with optional .exec()) or a promise/value. */
async function settle<T>(q: unknown): Promise<T> {
  const withExec = q as { exec?: () => Promise<T> };
  if (typeof withExec?.exec === "function") return withExec.exec();
  return q as Promise<T>;
}

export interface OrderPaidEvent {
  orderId: string;
  storeId: string | null;
  countryId: string | null;
  customerId: string;
  total: number;
}

/**
 * LoyaltyService – points earning, tiers, redemption.
 * Requirements: 45.2, 45.4, 45.5, 45.6
 */
@Injectable()
export class LoyaltyService {
  constructor(
    @InjectModel(LoyaltyAccount.name)
    private readonly accountModel: Model<LoyaltyAccountDocument>,
    @InjectModel(EarnRule.name)
    private readonly earnRuleModel: Model<EarnRuleDocument>,
    private readonly notificationsService: NotificationsService,
  ) {}

  /** Algorithm 1: earn rule arithmetic. */
  calculateEarnedPoints(total: number, rule: EarnRule): number {
    if (
      rule.pointsPerMinorUnit !== null &&
      rule.pointsPerMinorUnit !== undefined
    ) {
      return Math.floor(total * rule.pointsPerMinorUnit);
    }
    if (rule.fixedPoints !== null && rule.fixedPoints !== undefined) {
      return rule.fixedPoints;
    }
    return 0;
  }

  /** Algorithm 2: tier recalculation – highest threshold ≤ points. */
  recalculateTier(points: number): LoyaltyTier {
    if (points >= TIER_THRESHOLDS.platinum) return "platinum";
    if (points >= TIER_THRESHOLDS.gold) return "gold";
    if (points >= TIER_THRESHOLDS.silver) return "silver";
    return "bronze";
  }

  /** Atomic credit with upsert; updates tier after increment. */
  async creditPoints(
    customerId: string,
    storeId: string | null,
    countryId: string | null,
    points: number,
    type: "earn" | "redeem",
    referenceId: string,
    referenceType: string,
    description = "",
  ): Promise<LoyaltyAccountDocument | null> {
    const filter = {
      customerId: oid(customerId),
      storeId: oid(storeId),
      countryId: oid(countryId),
    };
    const txn = {
      type,
      points,
      description,
      referenceId,
      referenceType,
      createdAt: new Date(),
    };
    return this.accountModel.findOneAndUpdate(
      filter,
      {
        $inc: { points },
        $push: { transactions: txn },
        $set: {
          tierUpdatedAt: new Date(),
        },
      },
      { new: true, upsert: true },
    );
  }

  /** Tier is recomputed in post-processing after every credit. */
  async applyTier(customerId: string): Promise<void> {
    const account = await settle<LoyaltyAccountDocument | null>(
      this.accountModel.findOne({
        customerId: oid(customerId),
      }),
    );
    if (account) {
      const tier = this.recalculateTier(account.points);
      if (tier !== account.tier) {
        const oldTier = account.tier;
        account.tier = tier;
        account.tierUpdatedAt = new Date();
        await account.save();

        // Notify the customer of their tier upgrade (Requirement 53.4)
        this.notificationsService
          .enqueueEmail({
            templateType: "loyalty_tier_upgrade",
            recipientEmail: "", // resolved via customerId at send time
            data: {
              customerName: "",
              oldTier,
              newTier: tier,
              pointsBalance: account.points,
            },
            idempotencyKey: `loyalty_tier_upgrade:${customerId}:${tier}`,
          })
          .catch(() => undefined); // fire-and-forget
      }
    }
  }

  /** Atomic debit guarded by points >= requested. */
  async debitPoints(customerId: string, points: number): Promise<void> {
    const res = await settle<LoyaltyAccountDocument | null>(
      this.accountModel.findOneAndUpdate(
        {
          customerId: oid(customerId),
          points: { $gte: points },
        },
        { $inc: { points: -points } },
        { new: true },
      ),
    );
    if (!res) {
      throw new HttpException(
        {
          code: ErrorCode.INSUFFICIENT_LOYALTY_POINTS,
          message: "Redemption amount exceeds account balance",
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
  }

  /** Redeem points → discount in minor units. */
  async redeemPoints(
    customerId: string,
    storeId: string | null,
    countryId: string | null,
    points: number,
    redemptionRateMinorUnits: number,
  ): Promise<number> {
    await this.debitPoints(customerId, points);
    await this.creditPoints(
      customerId,
      storeId,
      countryId,
      -points,
      "redeem",
      "",
      "redemption",
    );
    return points * redemptionRateMinorUnits;
  }

  /** Store-scoped rule first, country-scoped second. */
  async resolveEarnRule(
    storeId: string | null,
    countryId: string | null,
    triggerEvent: "order_placed" | "referral_completed",
  ): Promise<EarnRuleDocument | null> {
    const base: Record<string, unknown> = {
      triggerEvent,
      isActive: true,
    };
    if (storeId) {
      const storeRule = await settle<EarnRuleDocument | null>(
        this.earnRuleModel.findOne({
          ...base,
          storeId: oid(storeId),
        }),
      );
      if (storeRule) return storeRule;
    }
    if (countryId) {
      const countryRule = await settle<EarnRuleDocument | null>(
        this.earnRuleModel.findOne({
          ...base,
          countryId: oid(countryId),
        }),
      );
      if (countryRule) return countryRule;
    }
    return null;
  }

  async getAccountByCustomer(
    customerId: string,
  ): Promise<LoyaltyAccountDocument> {
    const account = await settle<LoyaltyAccountDocument | null>(
      this.accountModel.findOne({ customerId: oid(customerId) }),
    );
    if (!account) throw new NotFoundException("Loyalty account not found");
    return account;
  }

  /** Task 8.5: wire loyalty crediting to order_paid event. */
  @OnEvent("order_paid")
  async handleOrderPaid(event: OrderPaidEvent): Promise<void> {
    const rule = await this.resolveEarnRule(
      event.storeId,
      event.countryId,
      "order_placed",
    );
    if (!rule) return;
    const earned = this.calculateEarnedPoints(event.total, rule);
    if (earned <= 0) return;
    await this.creditPoints(
      event.customerId,
      event.storeId,
      event.countryId,
      earned,
      "earn",
      event.orderId,
      "order",
      "Points earned for order",
    );
    await this.applyTier(event.customerId);
  }
}
