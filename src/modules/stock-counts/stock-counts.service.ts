import {
  ForbiddenException,
  Injectable,
  MethodNotAllowedException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { ClientSession, Model, Types } from "mongoose";
import { StockCount, StockCountDocument } from "./schemas/stock-count.schema";
import {
  StockLevel,
  StockLevelDocument,
} from "../inventory/schemas/stock-level.schema";
import {
  StockMovement,
  StockMovementDocument,
} from "../inventory/schemas/stock-movement.schema";
import { AuditService } from "../../core/audit/audit.service";
import { ErrorCode } from "../../shared/types/error-codes";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CreateStockCountDto } from "./dto/create-stock-count.dto";
import { SubmitLinesDto } from "./dto/submit-lines.dto";

const MANAGER_ROLES = new Set([
  "store_manager",
  "country_manager",
  "super_admin",
]);

@Injectable()
export class StockCountsService {
  constructor(
    @InjectModel(StockCount.name)
    private readonly stockCountModel: Model<StockCountDocument>,
    @InjectModel(StockLevel.name)
    private readonly stockLevelModel: Model<StockLevelDocument>,
    @InjectModel(StockMovement.name)
    private readonly stockMovementModel: Model<StockMovementDocument>,
    private readonly auditService: AuditService,
  ) {}

  private assertManager(ctx: ScopeContext) {
    if (!ctx.roles.some((r) => MANAGER_ROLES.has(r))) {
      throw new ForbiddenException({ code: ErrorCode.FORBIDDEN });
    }
  }

  /**
   * Task 4.2 — createCount
   * Snapshots current StockLevel.onHand for each in-scope variant as expectedQty.
   * Requirements: 2.1, 2.2
   */
  async createCount(
    dto: CreateStockCountDto,
    ctx: ScopeContext,
  ): Promise<StockCountDocument> {
    this.assertManager(ctx);

    const storeId = new Types.ObjectId(dto.storeId);

    // Build the query to find relevant stock levels
    const levelQuery: Record<string, unknown> = { storeId };
    if (dto.scope === "cycle" && dto.cycleFilter?.variantIds?.length) {
      levelQuery["variantId"] = {
        $in: dto.cycleFilter.variantIds.map((v) => new Types.ObjectId(v)),
      };
    }

    const levels = await this.stockLevelModel.find(levelQuery).exec();

    const lines = levels.map((l) => ({
      variantId: l.variantId,
      expectedQty: Math.max(0, l.onHand),
      countedQty: 0,
      variance: 0,
    }));

    return this.stockCountModel.create({
      storeId,
      countryId: ctx.countryIds?.[0]
        ? new Types.ObjectId(ctx.countryIds[0])
        : undefined,
      companyId: ctx.companyId ? new Types.ObjectId(ctx.companyId) : undefined,
      scope: dto.scope,
      cycleFilter: dto.cycleFilter ?? null,
      lines,
      status: "draft",
      notes: dto.notes ?? null,
    });
  }

  /**
   * Task 4.3 — submitLines: staff sets countedQty per line (status must be in_progress)
   * Requirements: 2.3
   */
  async submitLines(
    id: string,
    dto: SubmitLinesDto,
    ctx: ScopeContext,
  ): Promise<StockCountDocument> {
    const doc = await this.findById(id);
    if (doc.status !== "in_progress") {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `Cannot submit lines on a count with status '${doc.status}'`,
      });
    }

    const entryMap = new Map(
      dto.entries.map((e) => [e.variantId, e.countedQty]),
    );
    for (const line of doc.lines) {
      const counted = entryMap.get(String(line.variantId));
      if (counted !== undefined) line.countedQty = counted;
    }

    await this.stockCountModel
      .findByIdAndUpdate(doc._id, { $set: { lines: doc.lines } })
      .exec();

    return this.findById(id);
  }

  /**
   * Task 4.3 — submitCount: computes variance per line, transitions to under_review
   * Requirements: 2.3, 2.4
   */
  async submitCount(
    id: string,
    ctx: ScopeContext,
  ): Promise<StockCountDocument> {
    const doc = await this.findById(id);
    if (doc.status !== "in_progress") {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `Cannot submit a count with status '${doc.status}'`,
      });
    }

    for (const line of doc.lines) {
      line.variance = line.countedQty - line.expectedQty;
    }

    return (await this.stockCountModel
      .findByIdAndUpdate(
        doc._id,
        { $set: { lines: doc.lines, status: "under_review" } },
        { new: true },
      )
      .exec())!;
  }

  /**
   * Task 4.4 — approveCount: applies variances to StockLevel in a transaction
   * Requirements: 2.5
   */
  async approveCount(
    id: string,
    ctx: ScopeContext,
  ): Promise<StockCountDocument> {
    this.assertManager(ctx);

    const doc = await this.findById(id);

    if (doc.status === "approved") {
      throw new UnprocessableEntityException({
        code: ErrorCode.COUNT_ALREADY_APPROVED,
        message: "Stock count has already been approved",
      });
    }

    if (doc.status !== "under_review") {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `Cannot approve a count with status '${doc.status}'`,
      });
    }

    const session: ClientSession = await this.stockCountModel.db.startSession();
    let updated: StockCountDocument | null = null;

    try {
      await session.withTransaction(async () => {
        for (const line of doc.lines) {
          if (line.variance === 0) continue;

          await this.stockLevelModel
            .findOneAndUpdate(
              { storeId: doc.storeId, variantId: line.variantId },
              { $inc: { onHand: line.variance } },
              { session },
            )
            .exec();

          await this.stockMovementModel.create(
            [
              {
                storeId: doc.storeId,
                countryId: doc.countryId,
                variantId: line.variantId,
                type: "count_adjustment" as const,
                qty: Math.abs(line.variance),
                unitCost: 0,
                reference: `sc:${doc._id}`,
                referenceId: String(doc._id),
                notes: null,
                createdAt: new Date(),
              },
            ],
            { session },
          );
        }

        updated = await this.stockCountModel
          .findByIdAndUpdate(
            doc._id,
            {
              $set: {
                status: "approved",
                approvedBy: new Types.ObjectId(ctx.userId),
                approvedAt: new Date(),
              },
            },
            { new: true, session },
          )
          .exec();
      });
    } finally {
      await session.endSession();
    }

    this.auditService.enqueue({
      entity: "StockCount",
      entityId: id,
      action: "stock_count_approved",
      actorId: ctx.userId,
      storeId: String(doc.storeId),
      countryId: String(doc.countryId),
      before: { status: "under_review" },
      after: { status: "approved" },
    });

    return updated ?? (await this.findById(id));
  }

  async startCount(id: string, ctx: ScopeContext): Promise<StockCountDocument> {
    this.assertManager(ctx);
    const doc = await this.findById(id);
    if (doc.status !== "draft") {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `Cannot start a count with status '${doc.status}'`,
      });
    }
    return (await this.stockCountModel
      .findByIdAndUpdate(
        doc._id,
        { $set: { status: "in_progress" } },
        { new: true },
      )
      .exec())!;
  }

  async findAll(
    query: { storeId?: string; status?: string },
    ctx: ScopeContext,
  ) {
    const filter: Record<string, unknown> = {};
    if (!ctx.roles.includes("super_admin")) {
      filter["storeId"] = {
        $in: ctx.storeIds.map((s) => new Types.ObjectId(s)),
      };
    }
    if (query.storeId) filter["storeId"] = new Types.ObjectId(query.storeId);
    if (query.status) filter["status"] = query.status;
    return this.stockCountModel.find(filter).sort({ createdAt: -1 }).exec();
  }

  async findById(id: string): Promise<StockCountDocument> {
    const doc = await this.stockCountModel.findById(id).exec();
    if (!doc) throw new NotFoundException({ code: ErrorCode.NOT_FOUND });
    return doc;
  }

  delete(): never {
    throw new MethodNotAllowedException("Stock counts cannot be deleted");
  }

  /**
   * Redact expectedQty and variance from lines for store_staff role (Task 4.3).
   * Requirements: 2.4
   */
  redactForStaff(doc: StockCountDocument, ctx: ScopeContext) {
    const isStaffOnly =
      ctx.roles.length > 0 && ctx.roles.every((r) => !MANAGER_ROLES.has(r));

    if (!isStaffOnly) return doc.toObject();

    const obj = doc.toObject();
    obj.lines = obj.lines.map(
      (l: { variantId: unknown; countedQty: number }) => ({
        variantId: l.variantId,
        countedQty: l.countedQty,
      }),
    );
    return obj;
  }
}
