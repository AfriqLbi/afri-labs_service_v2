import {
  Injectable,
  NotFoundException,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Expense, ExpenseDocument } from "../schemas/expense.schema";
import { AccountingPeriod } from "../schemas/accounting-period.schema";
import { CreateExpenseDto } from "../dto/create-expense.dto";
import { assertPeriodOpen } from "../utils/period-close-lock";
import { AuditService } from "../../../core/audit/audit.service";
import { NotificationsService } from "../../notifications/notifications.service";
import { ErrorCode } from "../../../shared/types/error-codes";
import { ScopeContext } from "../../../shared/types/scope-context.types";

/**
 * ExpensesService – expense lifecycle with approval workflow.
 * Requirements: 49.2–49.6, 55.1
 */
@Injectable()
export class ExpensesService {
  constructor(
    @InjectModel(Expense.name)
    private readonly expenseModel: Model<ExpenseDocument>,
    @InjectModel(AccountingPeriod.name)
    private readonly periodsModel: Model<AccountingPeriod>,
    private readonly auditService: AuditService,
    private readonly notificationsService: NotificationsService,
  ) {}

  async createExpense(
    dto: CreateExpenseDto,
    ctx: ScopeContext,
  ): Promise<ExpenseDocument> {
    if (!dto.category || dto.category.trim() === "") {
      throw new HttpException(
        {
          code: ErrorCode.VALIDATION_ERROR,
          message: "category must not be empty",
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    if (!dto.amount || dto.amount <= 0) {
      throw new HttpException(
        {
          code: ErrorCode.VALIDATION_ERROR,
          message: "amount must be a positive integer",
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    await assertPeriodOpen(
      this.periodsModel,
      dto.storeId,
      dto.countryId,
      new Date(),
    );

    const expense = await this.expenseModel.create({
      storeId: new Types.ObjectId(dto.storeId),
      countryId: new Types.ObjectId(dto.countryId),
      category: dto.category,
      amount: dto.amount,
      currency: dto.currency,
      supplier: dto.supplier ?? null,
      receiptUrl: dto.receiptUrl ?? null,
      description: dto.description ?? null,
      status: "draft",
      submittedBy: new Types.ObjectId(ctx.userId),
    });

    return expense;
  }

  async findAll(ctx: ScopeContext): Promise<ExpenseDocument[]> {
    const query: Record<string, unknown> = {};
    if (ctx.storeIds?.length)
      query["storeId"] = {
        $in: ctx.storeIds.map((id) => new Types.ObjectId(id)),
      };
    if (ctx.countryIds?.length)
      query["countryId"] = {
        $in: ctx.countryIds.map((id) => new Types.ObjectId(id)),
      };
    return this.expenseModel.find(query).sort({ createdAt: -1 });
  }

  async findById(id: string): Promise<ExpenseDocument> {
    const expense = await this.expenseModel.findById(id);
    if (!expense) throw new NotFoundException("Expense not found");
    return expense;
  }

  async submitExpense(id: string, ctx: ScopeContext): Promise<ExpenseDocument> {
    const expense = await this.findById(id);
    if (expense.status !== "draft") {
      throw new HttpException(
        {
          code: ErrorCode.EXPENSE_STATUS_IMMUTABLE,
          message: "Only draft expenses can be submitted",
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    const submittedAt = new Date();
    await assertPeriodOpen(
      this.periodsModel,
      expense.storeId.toString(),
      expense.countryId.toString(),
      submittedAt,
    );

    expense.status = "submitted";
    expense.submittedAt = submittedAt;
    await expense.save();
    return expense;
  }

  async approveExpense(
    id: string,
    reviewerId: string,
    ctx: ScopeContext,
  ): Promise<ExpenseDocument> {
    const expense = await this.findById(id);
    if (expense.status !== "submitted") {
      throw new HttpException(
        {
          code: ErrorCode.EXPENSE_STATUS_IMMUTABLE,
          message: "Only submitted expenses can be approved",
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    expense.status = "approved";
    expense.reviewedBy = new Types.ObjectId(reviewerId);
    expense.reviewedAt = new Date();
    await expense.save();

    this.auditService.enqueue({
      entity: "Expense",
      entityId: id,
      action: "expense_approved",
      actorId: reviewerId,
      storeId: expense.storeId.toString(),
      countryId: expense.countryId.toString(),
    });

    // Notify the submitter that their expense was approved (Requirement 53.5)
    this.notificationsService
      .enqueueEmail({
        templateType: "expense_approved",
        recipientEmail: "", // submitter email resolved at send time via reviewerId lookup
        data: {
          expenseCategory: expense.category,
          amount: expense.amount,
          currency: expense.currency,
          approvedAt:
            expense.reviewedAt?.toISOString() ?? new Date().toISOString(),
        },
        idempotencyKey: `expense_approved:${id}`,
        storeId: expense.storeId.toString(),
        countryId: expense.countryId.toString(),
      })
      .catch(() => undefined); // fire-and-forget

    return expense;
  }

  async rejectExpense(
    id: string,
    reviewerId: string,
    rejectionReason: string,
    ctx: ScopeContext,
  ): Promise<ExpenseDocument> {
    if (!rejectionReason || rejectionReason.trim() === "") {
      throw new HttpException(
        {
          code: ErrorCode.VALIDATION_ERROR,
          message: "rejectionReason must not be empty",
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    const expense = await this.findById(id);
    if (expense.status !== "submitted") {
      throw new HttpException(
        {
          code: ErrorCode.EXPENSE_STATUS_IMMUTABLE,
          message: "Only submitted expenses can be rejected",
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    expense.status = "rejected";
    expense.reviewedBy = new Types.ObjectId(reviewerId);
    expense.reviewedAt = new Date();
    expense.rejectionReason = rejectionReason;
    await expense.save();
    return expense;
  }

  /**
   * Guard: amount and currency are immutable once status leaves draft.
   * Called from PATCH routes before any field update.
   */
  assertMutableFields(
    expense: ExpenseDocument,
    updates: Partial<{ amount: number; currency: string }>,
  ): void {
    if (expense.status !== "draft") {
      if (updates.amount !== undefined || updates.currency !== undefined) {
        throw new HttpException(
          {
            code: ErrorCode.EXPENSE_STATUS_IMMUTABLE,
            message:
              "amount and currency cannot be changed after the expense leaves draft status",
          },
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }
    }
  }
}
