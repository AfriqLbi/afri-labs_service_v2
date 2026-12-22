import {
  ForbiddenException,
  Injectable,
  MethodNotAllowedException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { ClientSession, Model, Types } from "mongoose";
import { StoreCredit, StoreCreditDocument } from "./schemas/store-credit.schema";
import { ErrorCode } from "../../shared/types/error-codes";
import { ScopeContext } from "../../shared/types/scope-context.types";

const MANAGER_ROLES = new Set(["store_manager", "country_manager", "super_admin"]);

@Injectable()
export class StoreCreditService {
  constructor(
    @InjectModel(StoreCredit.name)
    private readonly storeCreditModel: Model<StoreCreditDocument>,
  ) {}

  /**
   * Credit a customer's store balance. Upserts if no document exists.
   * Requirements: 7.2, 7.3
   */
  async creditBalance(
    customerId: string,
    storeId: string,
    countryId: string,
    amount: number,
    reason: string,
    orderId: string | null,
    session?: ClientSession,
  ): Promise<StoreCreditDocument> {
    return (await this.storeCreditModel
      .findOneAndUpdate(
        {
          customerId: new Types.ObjectId(customerId),
          storeId: new Types.ObjectId(storeId),
          countryId: new Types.ObjectId(countryId),
        },
        {
          $inc: { balance: amount },
          $push: {
            transactions: {
              type: "credit",
              amount,
              reason,
              orderId: orderId ? new Types.ObjectId(orderId) : null,
              createdAt: new Date(),
            },
          },
          $setOnInsert: { currency: "NGN" }, // default; callers should pass currency
        },
        { upsert: true, new: true, session },
      )
      .exec())!;
  }

  /**
   * Debit with atomic balance guard — throws STORE_CREDIT_INSUFFICIENT if balance insufficient.
   * Requirements: 7.2, 7.4
   */
  async debitBalance(
    customerId: string,
    storeId: string,
    countryId: string,
    amount: number,
    reason: string,
    orderId: string | null,
    session?: ClientSession,
  ): Promise<StoreCreditDocument> {
    const updated = await this.storeCreditModel
      .findOneAndUpdate(
        {
          customerId: new Types.ObjectId(customerId),
          storeId: new Types.ObjectId(storeId),
          countryId: new Types.ObjectId(countryId),
          balance: { $gte: amount },
        },
        {
          $inc: { balance: -amount },
          $push: {
            transactions: {
              type: "debit",
              amount,
              reason,
              orderId: orderId ? new Types.ObjectId(orderId) : null,
              createdAt: new Date(),
            },
          },
        },
        { new: true, session },
      )
      .exec();

    if (!updated) {
      throw new UnprocessableEntityException({
        code: ErrorCode.STORE_CREDIT_INSUFFICIENT,
        message: "Insufficient store credit balance",
      });
    }

    return updated;
  }

  async getBalance(customerId: string, storeId: string, countryId: string, ctx: ScopeContext): Promise<StoreCreditDocument | null> {
    return this.storeCreditModel
      .findOne({
        customerId: new Types.ObjectId(customerId),
        storeId: new Types.ObjectId(storeId),
        countryId: new Types.ObjectId(countryId),
      })
      .exec();
  }

  async manualCredit(
    customerId: string,
    dto: { storeId: string; countryId: string; amount: number; reason: string },
    ctx: ScopeContext,
  ): Promise<StoreCreditDocument> {
    if (!ctx.roles.some((r) => MANAGER_ROLES.has(r))) {
      throw new ForbiddenException({ code: ErrorCode.FORBIDDEN });
    }
    return this.creditBalance(customerId, dto.storeId, dto.countryId, dto.amount, dto.reason, null);
  }

  delete(): never {
    throw new MethodNotAllowedException("Store credit cannot be deleted");
  }
}
