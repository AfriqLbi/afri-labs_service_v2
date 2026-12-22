import {
  Injectable,
  NotFoundException,
  HttpException,
  HttpStatus,
  ForbiddenException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  AccountingPeriod,
  AccountingPeriodDocument,
} from "../schemas/accounting-period.schema";
import { CreateAccountingPeriodDto } from "../dto/create-accounting-period.dto";
import { AuditService } from "../../../core/audit/audit.service";
import { ScopeContext } from "../../../shared/types/scope-context.types";

/**
 * AccountingPeriodsService – manages accounting period open/close lifecycle.
 * Requirements: 50.2, 50.5, 50.6
 */
@Injectable()
export class AccountingPeriodsService {
  constructor(
    @InjectModel(AccountingPeriod.name)
    private readonly periodsModel: Model<AccountingPeriodDocument>,
    private readonly auditService: AuditService,
  ) {}

  async createPeriod(
    dto: CreateAccountingPeriodDto,
    ctx: ScopeContext,
  ): Promise<AccountingPeriodDocument> {
    const period = await this.periodsModel.create({
      period: dto.period,
      storeId: dto.storeId ? new Types.ObjectId(dto.storeId) : null,
      countryId: dto.countryId ? new Types.ObjectId(dto.countryId) : null,
      status: "open",
    });
    return period;
  }

  async findAll(ctx: ScopeContext): Promise<AccountingPeriodDocument[]> {
    const query: Record<string, unknown> = {};
    if (ctx.storeIds?.length)
      query["storeId"] = {
        $in: ctx.storeIds.map((id) => new Types.ObjectId(id)),
      };
    if (ctx.countryIds?.length)
      query["countryId"] = {
        $in: ctx.countryIds.map((id) => new Types.ObjectId(id)),
      };
    return this.periodsModel.find(query).sort({ period: -1 });
  }

  async findById(id: string): Promise<AccountingPeriodDocument> {
    const period = await this.periodsModel.findById(id);
    if (!period) throw new NotFoundException("AccountingPeriod not found");
    return period;
  }

  async closePeriod(
    id: string,
    userId: string,
    ctx: ScopeContext,
  ): Promise<AccountingPeriodDocument> {
    const period = await this.findById(id);
    period.status = "closed";
    period.closedBy = new Types.ObjectId(userId);
    period.closedAt = new Date();
    await period.save();

    this.auditService.enqueue({
      entity: "AccountingPeriod",
      entityId: id,
      action: "period_closed",
      actorId: userId,
      storeId: period.storeId?.toString() ?? null,
      countryId: period.countryId?.toString() ?? null,
    });

    return period;
  }

  async reopenPeriod(
    id: string,
    userId: string,
    ctx: ScopeContext,
  ): Promise<AccountingPeriodDocument> {
    // Only super_admin may reopen a period
    const isSuperAdmin = ctx.roles?.includes("super_admin");
    if (!isSuperAdmin) {
      throw new ForbiddenException(
        "Only super_admin can reopen a closed period",
      );
    }

    const period = await this.findById(id);
    period.status = "open";
    await period.save();

    this.auditService.enqueue({
      entity: "AccountingPeriod",
      entityId: id,
      action: "period_reopened",
      actorId: userId,
      storeId: period.storeId?.toString() ?? null,
      countryId: period.countryId?.toString() ?? null,
    });

    return period;
  }
}
