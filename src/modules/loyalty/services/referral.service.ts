import * as crypto from "crypto";
import {
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  ReferralCode,
  ReferralCodeDocument,
} from "../schemas/referral-code.schema";
import { EarnRule, EarnRuleDocument } from "../schemas/earn-rule.schema";
import { User, UserDocument } from "../../auth/schemas/user.schema";
import { ErrorCode } from "../../../shared/types/error-codes";
import { LoyaltyService } from "./loyalty.service";

const REFERRAL_CHARSET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const MAX_GENERATION_ATTEMPTS = 10;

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

/**
 * ReferralService – referral code generation and dual-credit rewards.
 * Requirements: 46.2, 46.3, 46.4
 */
@Injectable()
export class ReferralService {
  constructor(
    @InjectModel(ReferralCode.name)
    private readonly referralCodeModel: Model<ReferralCodeDocument>,
    @InjectModel(EarnRule.name)
    private readonly earnRuleModel: Model<EarnRuleDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly loyaltyService: LoyaltyService,
  ) {}

  /** Algorithm 3: 8-char uppercase alphanumeric, unique. */
  async generateCode(
    customerId: string,
    storeId?: string | null,
    countryId?: string | null,
  ): Promise<ReferralCodeDocument> {
    for (let attempt = 0; attempt < MAX_GENERATION_ATTEMPTS; attempt++) {
      const bytes = crypto.randomBytes(8);
      let code = "";
      for (let i = 0; i < 8; i++) {
        code += REFERRAL_CHARSET[bytes[i] % 36];
      }
      const exists = await settle<ReferralCodeDocument | null>(
        this.referralCodeModel.findOne({ code }),
      );
      if (exists) continue;
      return this.referralCodeModel.create({
        code,
        ownerId: oid(customerId) as Types.ObjectId,
        storeId: oid(storeId ?? null) as Types.ObjectId | null,
        countryId: oid(countryId ?? null) as Types.ObjectId | null,
        usageCount: 0,
        maxUsage: null,
        isActive: true,
      });
    }
    throw new HttpException(
      {
        code: ErrorCode.INTERNAL_ERROR,
        message: "Could not generate a unique referral code",
      },
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
  }

  /** Atomic apply: usageCount < maxUsage (or unlimited), increment, set referredBy. */
  async applyCode(code: string, newUserId: string): Promise<void> {
    const referral = await this.referralCodeModel
      .findOneAndUpdate(
        {
          code: code.toUpperCase(),
          isActive: true,
          $or: [
            { maxUsage: null },
            { $expr: { $lt: ["$usageCount", "$maxUsage"] } },
          ],
        },
        { $inc: { usageCount: 1 } },
        { new: true },
      )
      .exec();
    if (!referral) {
      throw new HttpException(
        {
          code: ErrorCode.REFERRAL_CODE_EXHAUSTED,
          message: "Referral code is invalid or exhausted",
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    await this.userModel
      .findByIdAndUpdate(newUserId, {
        $set: { referredBy: referral.ownerId },
      })
      .exec();
  }

  /**
   * Dual credit on first paid order: both referrer and referred user
   * receive points from the `referral_completed` earn rule.
   */
  async processReferralReward(
    referredUserId: string,
    orderId: string,
    storeId: string | null = null,
    countryId: string | null = null,
  ): Promise<void> {
    const user = await settle<UserDocument | null>(
      this.userModel.findById(referredUserId),
    );
    if (!user) throw new NotFoundException("User not found");
    const referredBy = (user as unknown as { referredBy?: Types.ObjectId })
      .referredBy;
    if (!referredBy) return;

    const rule = await settle<EarnRuleDocument | null>(
      this.earnRuleModel.findOne({
        triggerEvent: "referral_completed",
        isActive: true,
      }),
    );
    if (!rule || rule.fixedPoints == null) return;

    const points = rule.fixedPoints;
    await this.loyaltyService.creditPoints(
      String(referredBy),
      storeId,
      countryId,
      points,
      "earn",
      orderId,
      "referral",
      "Referral reward – referrer",
    );
    await this.loyaltyService.creditPoints(
      referredUserId,
      storeId,
      countryId,
      points,
      "earn",
      orderId,
      "referral",
      "Referral reward – referred user",
    );
    await this.loyaltyService.applyTier(String(referredBy));
    await this.loyaltyService.applyTier(referredUserId);
  }

  async listOwnCodes(customerId: string): Promise<ReferralCodeDocument[]> {
    return settle<ReferralCodeDocument[]>(
      this.referralCodeModel.find({ ownerId: oid(customerId) }),
    );
  }
}
