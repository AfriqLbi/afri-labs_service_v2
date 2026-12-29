import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  StockMovement,
  StockMovementDocument,
} from "./schemas/stock-movement.schema";
import { StockLevel, StockLevelDocument } from "./schemas/stock-level.schema";
import { Store, StoreDocument } from "../organisation/schemas/store.schema";
import { ReceiveStockDto } from "./dto/receive-stock.dto";
import { AuditService } from "../../core/audit/audit.service";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { AccountingPeriod } from "../accounting/schemas/accounting-period.schema";
import { assertPeriodOpen } from "../accounting/utils/period-close-lock";
import { computeAverageCost } from "../../shared/utils/money";

export interface ReceiveStockResult {
  stockMovement: StockMovementDocument;
  stockLevel: StockLevelDocument;
}

/**
 * InventoryService — owns the stock ledger write paths.
 *
 * Task 17.2 implements receiveStock() only: recording an inbound receipt as
 * an append-only StockMovement plus the matching StockLevel upsert inside a
 * single MongoDB transaction (Requirements 19.2, 19.3, 20.3).
 *
 * Reservation / release / commit transactional paths (Tasks 18.x) will extend
 * this service later; the session-per-transaction pattern established here is
 * the one they will reuse.
 */
@Injectable()
export class InventoryService {
  constructor(
    @InjectModel(StockMovement.name)
    private readonly stockMovementModel: Model<StockMovementDocument>,
    @InjectModel(StockLevel.name)
    private readonly stockLevelModel: Model<StockLevelDocument>,
    @InjectModel(Store.name)
    private readonly storeModel: Model<StoreDocument>,
    @InjectModel(AccountingPeriod.name)
    private readonly accountingPeriodModel: Model<any>,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Record an inbound stock receipt (Requirement 19.2).
   *
   * Runs inside a single MongoDB transaction:
   *   1. create a StockMovement of type 'receive' (append-only, Req 19.3)
   *   2. upsert StockLevel with $inc { onHand: qty } (Req 20.1/20.3)
   *   3. recompute the weighted average cost (Req 20.3):
   *        newAvg = round((onHand_before * oldAvg + qty * unitCost)
   *                       / (onHand_before + qty))
   *
   * The StockLevel `available` value is never touched here — it is a read-time
   * virtual (Requirement 20.2 / Property 27).
   */
  async receiveStock(
    dto: ReceiveStockDto,
    ctx: ScopeContext,
  ): Promise<ReceiveStockResult> {
    // Scope check: non-super_admin callers may only receive stock for stores
    // within their storeIds claim.
    if (
      !ctx.roles.includes("super_admin") &&
      !ctx.storeIds.includes(dto.storeId)
    ) {
      throw new ForbiddenException({
        code: "SCOPE_VIOLATION",
        message: `Store ${dto.storeId} is outside your assigned scope`,
      });
    }

    // Transactions require a session from the shared connection (replica set)
    const session = await this.stockLevelModel.db.startSession();

    let result!: ReceiveStockResult;
    // Captured inside the transaction for the post-commit audit payload
    let auditedOnHandBefore = 0;
    let auditedAverageCostBefore = 0;

    try {
      await session.withTransaction(async () => {
        // The stock documents require countryId (storeId/countryId index
        // policy, Requirement 38.1); derive it from the owning Store.
        const store = await this.storeModel
          .findById(dto.storeId)
          .session(session)
          .exec();
        if (!store) {
          throw new NotFoundException(`Store ${dto.storeId} not found`);
        }

        const storeId = new Types.ObjectId(dto.storeId);
        const variantId = new Types.ObjectId(dto.variantId);

        // Read the pre-movement level inside the same session so the average
        // cost basis is consistent with the transaction snapshot.
        const level = await this.stockLevelModel
          .findOne({ storeId, variantId })
          .session(session)
          .exec();

        const onHandBefore = level ? level.onHand : 0;
        const previousAverageCost = level ? level.averageCost : 0;
        auditedOnHandBefore = onHandBefore;
        auditedAverageCostBefore = previousAverageCost;

        // Weighted-average cost (design.md §5). When the receipt carries no
        // unit cost (e.g. a cost-free transfer), keep the existing basis.
        const nextAverageCost =
          dto.unitCost != null
            ? computeAverageCost(
                onHandBefore,
                previousAverageCost,
                dto.qty,
                dto.unitCost,
              )
            : previousAverageCost;

        const createdAt = new Date();

        // Phase 4: period-close lock before ledger write (Requirement 55.3)
        await assertPeriodOpen(
          this.accountingPeriodModel,
          dto.storeId,
          String(store.countryId),
          createdAt,
        );

        // Append-only ledger write — never updated or deleted afterwards
        // (Requirement 19.3 / Property 23).
        const [stockMovement] = await this.stockMovementModel.create(
          [
            {
              storeId,
              countryId: store.countryId,
              variantId,
              type: "receive" as const,
              qty: dto.qty,
              unitCost: dto.unitCost ?? null,
              reference: dto.reference,
              referenceId: dto.referenceId,
              notes: dto.notes ?? null,
              createdAt,
            },
          ],
          { session },
        );

        // Atomic upsert: first receipt creates the summary row via the
        // unique { storeId, variantId } index; later receipts increment it.
        const stockLevel = await this.stockLevelModel.findOneAndUpdate(
          { storeId, variantId },
          {
            $inc: { onHand: dto.qty },
            $set: {
              countryId: store.countryId,
              averageCost: nextAverageCost,
            },
          },
          { upsert: true, new: true, session },
        );

        result = { stockMovement, stockLevel };
      });
    } finally {
      await session.endSession();
    }

    // Fire-and-forget audit event (Requirement 5.5) — isolated from the caller
    this.auditService.enqueue({
      entity: "StockMovement",
      entityId: String(result.stockMovement._id),
      action: "stock_movement_created",
      actorId: ctx.userId,
      storeId: dto.storeId,
      countryId: String(result.stockMovement.countryId),
      before: {
        onHand: auditedOnHandBefore,
        averageCost: auditedAverageCostBefore,
      },
      after: {
        type: "receive",
        qty: dto.qty,
        unitCost: dto.unitCost ?? null,
        onHand: auditedOnHandBefore + dto.qty,
        averageCost: result.stockLevel.averageCost,
      },
    });

    return result;
  }

  // ─── Intentionally no update/delete paths for StockMovement ───────────────
  // The ledger is append-only by design (Requirement 19.3 / Property 23).
  // HTTP 405 is returned at the controller level for PATCH / DELETE requests.
}
