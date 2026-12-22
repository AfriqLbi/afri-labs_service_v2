import {
  ForbiddenException,
  Injectable,
  MethodNotAllowedException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Settlement, SettlementDocument } from "./schemas/settlement.schema";
import { ErrorCode } from "../../shared/types/error-codes";
import { ScopeContext } from "../../shared/types/scope-context.types";

const FINANCE_ROLES = new Set(["finance", "super_admin"]);

@Injectable()
export class ReconciliationService {
  constructor(
    @InjectModel(Settlement.name)
    private readonly settlementModel: Model<SettlementDocument>,
  ) {}

  /** Requirements: 9.4, 9.5 */
  async resolveSettlement(id: string, notes: string, ctx: ScopeContext): Promise<SettlementDocument> {
    if (!ctx.roles.some((r) => FINANCE_ROLES.has(r))) {
      throw new ForbiddenException({ code: ErrorCode.FORBIDDEN });
    }

    const doc = await this.settlementModel.findById(id).exec();
    if (!doc) throw new NotFoundException({ code: ErrorCode.NOT_FOUND });

    if (doc.status === "resolved") {
      throw new UnprocessableEntityException({
        code: ErrorCode.SETTLEMENT_ALREADY_RESOLVED,
        message: "Settlement has already been resolved",
      });
    }

    return (await this.settlementModel
      .findByIdAndUpdate(
        id,
        {
          $set: {
            status: "resolved",
            resolvedBy: new Types.ObjectId(ctx.userId),
            resolvedAt: new Date(),
            notes,
          },
        },
        { new: true },
      )
      .exec())!;
  }

  async findAll(query: { status?: string; gateway?: string }, ctx: ScopeContext) {
    if (!ctx.roles.some((r) => FINANCE_ROLES.has(r))) {
      throw new ForbiddenException({ code: ErrorCode.FORBIDDEN });
    }
    const filter: Record<string, unknown> = {};
    if (query.status) filter["status"] = query.status;
    if (query.gateway) filter["gateway"] = query.gateway;
    if (!ctx.roles.includes("super_admin")) {
      filter["companyId"] = new Types.ObjectId(ctx.companyId);
    }
    return this.settlementModel.find(filter).sort({ createdAt: -1 }).exec();
  }

  async findById(id: string, ctx: ScopeContext): Promise<SettlementDocument> {
    if (!ctx.roles.some((r) => FINANCE_ROLES.has(r))) {
      throw new ForbiddenException({ code: ErrorCode.FORBIDDEN });
    }
    const doc = await this.settlementModel.findById(id).exec();
    if (!doc) throw new NotFoundException({ code: ErrorCode.NOT_FOUND });
    return doc;
  }

  delete(): never {
    throw new MethodNotAllowedException("Settlements cannot be deleted");
  }
}
