import {
  ForbiddenException,
  Injectable,
  MethodNotAllowedException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { ClientSession, Model, Types } from "mongoose";
import { GiftCard, GiftCardDocument } from "./schemas/gift-card.schema";
import { AuditService } from "../../core/audit/audit.service";
import { ErrorCode } from "../../shared/types/error-codes";
import { ScopeContext } from "../../shared/types/scope-context.types";

const MANAGER_ROLES = new Set(["store_manager", "country_manager", "super_admin"]);

@Injectable()
export class GiftCardService {
  constructor(
    @InjectModel(GiftCard.name)
    private readonly giftCardModel: Model<GiftCardDocument>,
    private readonly auditService: AuditService,
  ) {}

  /** Requirements: 6.2, 6.5 */
  async issueGiftCard(
    dto: {
      code: string;
      companyId: string;
      storeId?: string;
      countryId?: string;
      currency: string;
      initialValue: number;
      expiresAt?: Date | null;
      issuedToCustomerId?: string | null;
    },
    ctx: ScopeContext,
  ): Promise<GiftCardDocument> {
    if (!ctx.roles.some((r) => MANAGER_ROLES.has(r))) {
      throw new ForbiddenException({ code: ErrorCode.FORBIDDEN });
    }

    const doc = await this.giftCardModel.create({
      code: dto.code.toUpperCase(),
      companyId: new Types.ObjectId(dto.companyId),
      storeId: dto.storeId ? new Types.ObjectId(dto.storeId) : null,
      countryId: dto.countryId ? new Types.ObjectId(dto.countryId) : null,
      currency: dto.currency,
      initialValue: dto.initialValue,
      balance: dto.initialValue,
      expiresAt: dto.expiresAt ?? null,
      issuedToCustomerId: dto.issuedToCustomerId ? new Types.ObjectId(dto.issuedToCustomerId) : null,
      status: "active",
    });

    this.auditService.enqueue({
      entity: "GiftCard",
      entityId: String(doc._id),
      action: "gift_card_issued",
      actorId: ctx.userId,
      storeId: dto.storeId ?? "",
      countryId: dto.countryId ?? "",
      before: null,
      after: { code: doc.code, initialValue: doc.initialValue },
    });

    return doc;
  }

  /**
   * Atomic redemption with balance guard.
   * Requirements: 6.2, 6.3
   */
  async redeemGiftCard(
    code: string,
    appliedAmount: number,
    orderId: string,
    session?: ClientSession,
  ): Promise<GiftCardDocument> {
    const card = await this.giftCardModel.findOne({ code: code.toUpperCase() }).exec();
    if (!card || card.status === "voided") {
      throw new UnprocessableEntityException({ code: ErrorCode.GIFT_CARD_INVALID, message: "Gift card not found or voided" });
    }
    if (card.status === "expired" || (card.expiresAt && card.expiresAt <= new Date())) {
      throw new UnprocessableEntityException({ code: ErrorCode.GIFT_CARD_EXPIRED, message: "Gift card has expired" });
    }
    if (card.status !== "active") {
      throw new UnprocessableEntityException({ code: ErrorCode.GIFT_CARD_INVALID, message: "Gift card is not active" });
    }

    const updated = await this.giftCardModel
      .findOneAndUpdate(
        {
          code: code.toUpperCase(),
          status: "active",
          balance: { $gte: appliedAmount },
        },
        [
          {
            $set: {
              balance: { $subtract: ["$balance", appliedAmount] },
              status: {
                $cond: {
                  if: { $lte: [{ $subtract: ["$balance", appliedAmount] }, 0] },
                  then: "redeemed",
                  else: "$status",
                },
              },
            },
          },
        ],
        { new: true, session },
      )
      .exec();

    if (!updated) {
      throw new UnprocessableEntityException({ code: ErrorCode.GIFT_CARD_INVALID, message: "Insufficient gift card balance" });
    }

    return updated;
  }

  async voidGiftCard(code: string, ctx: ScopeContext): Promise<GiftCardDocument> {
    if (!ctx.roles.includes("super_admin")) {
      throw new ForbiddenException({ code: ErrorCode.FORBIDDEN });
    }
    const updated = await this.giftCardModel
      .findOneAndUpdate({ code: code.toUpperCase() }, { $set: { status: "voided" } }, { new: true })
      .exec();
    if (!updated) throw new NotFoundException({ code: ErrorCode.NOT_FOUND });
    return updated;
  }

  async findByCode(code: string): Promise<GiftCardDocument> {
    const doc = await this.giftCardModel.findOne({ code: code.toUpperCase() }).exec();
    if (!doc) throw new NotFoundException({ code: ErrorCode.NOT_FOUND });
    return doc;
  }

  delete(): never {
    throw new MethodNotAllowedException("Gift cards cannot be deleted");
  }
}
