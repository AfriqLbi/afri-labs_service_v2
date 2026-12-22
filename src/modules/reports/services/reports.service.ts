import {
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { InjectQueue } from "@nestjs/bullmq";
import { Model, Types } from "mongoose";
import { Queue } from "bullmq";
import {
  ReportRun,
  ReportRunDocument,
  ReportType,
} from "../schemas/report-run.schema";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import { ErrorCode } from "../../../shared/types/error-codes";
import { ScopeContext } from "../../../shared/types/scope-context.types";

export const REPORT_RUN_JOB_NAME = "run_report";

export interface RequestReportDto {
  reportType: ReportType;
  scopeType: "store" | "country" | "company";
  scopeId: string;
  dateFrom: Date;
  dateTo: Date;
}

/**
 * ReportsService – validates scope, queues report runs.
 * Requirements: 48.2, 48.5, 48.6
 */
@Injectable()
export class ReportsService {
  constructor(
    @InjectModel(ReportRun.name)
    private readonly reportRunModel: Model<ReportRunDocument>,
    @InjectQueue(QUEUE_NAMES.REPORTS)
    private readonly reportsQueue: Queue,
  ) {}

  async requestReport(
    dto: RequestReportDto,
    ctx: ScopeContext,
  ): Promise<ReportRunDocument> {
    if (new Date(dto.dateFrom).getTime() > new Date(dto.dateTo).getTime()) {
      throw new HttpException(
        {
          code: ErrorCode.INVALID_DATE_RANGE,
          message: "dateFrom must not be after dateTo",
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    // Scope isolation: user scope must cover the requested scope
    const covered = userScopeCovers(ctx, dto.scopeType, dto.scopeId);
    if (!covered) {
      throw new HttpException(
        {
          code: ErrorCode.REPORT_SCOPE_FORBIDDEN,
          message: "Requested report scope is outside your access scope",
        },
        HttpStatus.FORBIDDEN,
      );
    }

    const run = await this.reportRunModel.create({
      reportType: dto.reportType,
      scopeType: dto.scopeType,
      scopeId: new Types.ObjectId(dto.scopeId),
      dateFrom: new Date(dto.dateFrom),
      dateTo: new Date(dto.dateTo),
      requestedBy: new Types.ObjectId(ctx.userId),
      status: "queued",
    });

    await this.reportsQueue.add(REPORT_RUN_JOB_NAME, {
      reportRunId: String(run._id),
    });

    return run;
  }

  async findAll(ctx: ScopeContext): Promise<ReportRunDocument[]> {
    const query: Record<string, unknown> = {
      requestedBy: new Types.ObjectId(ctx.userId),
    };
    return this.reportRunModel.find(query).sort({ createdAt: -1 }).exec();
  }

  async findById(id: string): Promise<ReportRunDocument> {
    const run = await this.reportRunModel.findById(id).exec();
    if (!run) throw new NotFoundException("Report run not found");
    return run;
  }
}

/**
 * Pure scope coverage check exported for property testing.
 * super_admin covers everything; country_manager covers countries and
 * stores within their countries; store_manager covers their stores.
 */
export function userScopeCovers(
  ctx: ScopeContext,
  scopeType: "store" | "country" | "company",
  scopeId: string,
): boolean {
  if (ctx.roles.includes("super_admin")) return true;
  if (scopeType === "company") return ctx.roles.includes("super_admin");
  if (scopeType === "country") {
    return (
      ctx.roles.includes("country_manager") &&
      ctx.countryIds.map(String).includes(scopeId)
    );
  }
  return ctx.storeIds.map(String).includes(scopeId);
}
