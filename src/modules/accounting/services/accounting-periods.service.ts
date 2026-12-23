import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  StreamableFile,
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
import { Order, OrderDocument } from "../../orders/schemas/order.schema";
import {
  Payment,
  PaymentDocument,
} from "../../payments/schemas/payment.schema";
import {
  StockMovement,
  StockMovementDocument,
} from "../../inventory/schemas/stock-movement.schema";
import { Expense, ExpenseDocument } from "../schemas/expense.schema";

/** Converts an array of plain objects to RFC-4180 CSV. */
function toCsv(rows: Record<string, unknown>[]): Buffer {
  if (rows.length === 0) return Buffer.from("(no records)\n", "utf8");
  const headers = Object.keys(rows[0]);
  const escape = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [
    headers.join(","),
    ...rows.map((r) => headers.map((h) => escape(r[h])).join(",")),
  ];
  return Buffer.from(lines.join("\n"), "utf8");
}

/** Parse 'YYYY-MM' into {gte, lt} UTC Date range. */
function periodDateRange(period: string): { gte: Date; lt: Date } {
  const [y, m] = period.split("-").map(Number);
  const gte = new Date(Date.UTC(y, m - 1, 1));
  const lt = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1));
  return { gte, lt };
}

/**
 * AccountingPeriodsService – accounting period lifecycle + CSV export.
 * Requirements: 50.2, 50.5, 50.6
 */
@Injectable()
export class AccountingPeriodsService {
  constructor(
    @InjectModel(AccountingPeriod.name)
    private readonly periodsModel: Model<AccountingPeriodDocument>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Payment.name)
    private readonly paymentModel: Model<PaymentDocument>,
    @InjectModel(StockMovement.name)
    private readonly stockMovementModel: Model<StockMovementDocument>,
    @InjectModel(Expense.name)
    private readonly expenseModel: Model<ExpenseDocument>,
    private readonly auditService: AuditService,
  ) {}

  async createPeriod(
    dto: CreateAccountingPeriodDto,
    _ctx: ScopeContext,
  ): Promise<AccountingPeriodDocument> {
    return this.periodsModel.create({
      period: dto.period,
      storeId: dto.storeId ? new Types.ObjectId(dto.storeId) : null,
      countryId: dto.countryId ? new Types.ObjectId(dto.countryId) : null,
      status: "open",
    });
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
    _ctx: ScopeContext,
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
    if (!ctx.roles?.includes("super_admin")) {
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

  /**
   * Export period data as a multi-section CSV (Requirements 50.5, 50.6).
   *
   * Returns four sections separated by blank lines:
   *   ORDERS, PAYMENTS, STOCK_MOVEMENTS, EXPENSES
   *
   * Scope filter: storeId and/or countryId from the period document.
   */
  async exportPeriod(id: string): Promise<StreamableFile> {
    const period = await this.findById(id);
    const { gte, lt } = periodDateRange(period.period);

    const scopeFilter: Record<string, unknown> = {};
    if (period.storeId) scopeFilter["storeId"] = period.storeId;
    if (period.countryId) scopeFilter["countryId"] = period.countryId;

    const dateFilter = { createdAt: { $gte: gte, $lt: lt } };
    const query = { ...scopeFilter, ...dateFilter };

    // ── Orders ──────────────────────────────────────────────────────────
    const orders = await this.orderModel.find(query).lean().exec();
    const orderRows = orders.map((o: any) => ({
      orderNumber: o.orderNumber ?? "",
      status: o.status ?? "",
      total: o.total ?? 0,
      currency: o.currency ?? "",
      storeId: String(o.storeId ?? ""),
      countryId: String(o.countryId ?? ""),
      createdAt: o.createdAt?.toISOString() ?? "",
    }));

    // ── Payments ─────────────────────────────────────────────────────────
    const payments = await this.paymentModel.find(query).lean().exec();
    const paymentRows = payments.map((p: any) => ({
      reference: p.reference ?? "",
      provider: p.provider ?? "",
      status: p.status ?? "",
      amountMinorUnits: p.amountMinorUnits ?? 0,
      currency: p.currency ?? "",
      storeId: String(p.storeId ?? ""),
      countryId: String(p.countryId ?? ""),
      createdAt: p.createdAt?.toISOString() ?? "",
    }));

    // ── Stock movements ──────────────────────────────────────────────────
    const movements = await this.stockMovementModel.find(query).lean().exec();
    const movementRows = movements.map((m: any) => ({
      type: m.type ?? "",
      variantId: String(m.variantId ?? ""),
      qty: m.qty ?? 0,
      unitCost: m.unitCost ?? 0,
      reference: m.reference ?? "",
      storeId: String(m.storeId ?? ""),
      countryId: String(m.countryId ?? ""),
      createdAt: m.createdAt?.toISOString() ?? "",
    }));

    // ── Expenses ─────────────────────────────────────────────────────────
    const expenses = await this.expenseModel.find(query).lean().exec();
    const expenseRows = expenses.map((e: any) => ({
      category: e.category ?? "",
      amount: e.amount ?? 0,
      currency: e.currency ?? "",
      status: e.status ?? "",
      supplier: e.supplier ?? "",
      storeId: String(e.storeId ?? ""),
      countryId: String(e.countryId ?? ""),
      submittedAt: e.submittedAt?.toISOString() ?? "",
    }));

    const sections = [
      `ORDERS (${period.period})`,
      toCsv(orderRows).toString("utf8"),
      "",
      `PAYMENTS (${period.period})`,
      toCsv(paymentRows).toString("utf8"),
      "",
      `STOCK_MOVEMENTS (${period.period})`,
      toCsv(movementRows).toString("utf8"),
      "",
      `EXPENSES (${period.period})`,
      toCsv(expenseRows).toString("utf8"),
    ].join("\n");

    const buf = Buffer.from(sections, "utf8");
    return new StreamableFile(buf, {
      type: "text/csv",
      disposition: `attachment; filename="period-${period.period}.csv"`,
    });
  }
}
