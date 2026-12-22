import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Order, OrderDocument } from "../../../orders/schemas/order.schema";
import { StockLevel } from "../../../inventory/schemas/stock-level.schema";
import {
  Transfer,
  TransferDocument,
} from "../../../transfers/schemas/transfer.schema";
import {
  Variant,
  VariantDocument,
} from "../../../catalogue/schemas/variant.schema";
import { ReportType } from "../../schemas/report-run.schema";

export interface ReportParams {
  reportType: ReportType;
  scopeType: "store" | "country" | "company";
  scopeId: string;
  dateFrom: Date;
  dateTo: Date;
}

/** Column headers per report type (Requirement 48.7). */
export const REPORT_COLUMNS: Record<ReportType, string[]> = {
  sales_summary: [
    "date",
    "storeId",
    "orderCount",
    "grossRevenue",
    "returns",
    "netRevenue",
  ],
  order_list: [
    "orderNumber",
    "createdAt",
    "customerEmail",
    "status",
    "total",
    "currency",
    "storeId",
  ],
  stock_value: [
    "variantId",
    "sku",
    "storeId",
    "onHand",
    "averageCost",
    "totalValue",
  ],
  margin_analysis: [
    "variantId",
    "sku",
    "revenue",
    "costOfGoodsSold",
    "grossMargin",
  ],
  delivery_cost_vs_fee: [
    "orderId",
    "deliveryFee",
    "actualDeliveryCost",
    "delta",
  ],
  transfer_summary: [
    "transferId",
    "fromStoreId",
    "toStoreId",
    "variantId",
    "qty",
    "transferredAt",
    "status",
  ],
};

/**
 * Report builders – each returns plain rows suitable for json2csv.
 * Requirement 48.7
 */
@Injectable()
export class ReportBuilders {
  constructor(
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(StockLevel.name)
    private readonly stockLevelModel: Model<any>,
    @InjectModel(Transfer.name)
    private readonly transferModel: Model<TransferDocument>,
    @InjectModel(Variant.name)
    private readonly variantModel: Model<VariantDocument>,
  ) {}

  private scopeFilter(params: ReportParams): Record<string, unknown> {
    switch (params.scopeType) {
      case "store":
        return { storeId: new Types.ObjectId(params.scopeId) };
      case "country":
        return { countryId: new Types.ObjectId(params.scopeId) };
      default:
        return {};
    }
  }

  private dateFilter(params: ReportParams): Record<string, unknown> {
    return {
      createdAt: { $gte: params.dateFrom, $lte: params.dateTo },
    };
  }

  async build(params: ReportParams): Promise<Record<string, unknown>[]> {
    switch (params.reportType) {
      case "sales_summary":
        return this.salesSummary(params);
      case "order_list":
        return this.orderList(params);
      case "stock_value":
        return this.stockValue(params);
      case "margin_analysis":
        return this.marginAnalysis(params);
      case "delivery_cost_vs_fee":
        return this.deliveryCost(params);
      case "transfer_summary":
        return this.transferSummary(params);
      default:
        return [];
    }
  }

  async salesSummary(params: ReportParams) {
    const orders = await this.orderModel
      .find({ ...this.scopeFilter(params), ...this.dateFilter(params) })
      .exec();
    const byKey = new Map<string, Record<string, unknown>>();
    for (const order of orders) {
      const date = order.createdAt?.toISOString().slice(0, 10) ?? "";
      const key = `${date}|${String(order.storeId ?? "")}`;
      const row = byKey.get(key) ?? {
        date,
        storeId: String(order.storeId ?? ""),
        orderCount: 0,
        grossRevenue: 0,
        returns: 0,
        netRevenue: 0,
      };
      row.orderCount = (row.orderCount as number) + 1;
      const total = (order as any).total ?? 0;
      if ((order as any).status === "refunded") {
        row.returns = (row.returns as number) + total;
      } else {
        row.grossRevenue = (row.grossRevenue as number) + total;
      }
      row.netRevenue = (row.grossRevenue as number) - (row.returns as number);
      byKey.set(key, row);
    }
    return [...byKey.values()];
  }

  async orderList(params: ReportParams) {
    const orders = await this.orderModel
      .find({ ...this.scopeFilter(params), ...this.dateFilter(params) })
      .exec();
    return orders.map((o) => ({
      orderNumber: (o as any).orderNumber ?? "",
      createdAt: o.createdAt,
      customerEmail: (o as any).customerEmail ?? "",
      status: (o as any).status ?? "",
      total: (o as any).total ?? 0,
      currency: (o as any).currency ?? "",
      storeId: String((o as any).storeId ?? ""),
    }));
  }

  async stockValue(params: ReportParams) {
    const levels = await this.stockLevelModel
      .find(this.scopeFilter(params))
      .exec();
    return levels.map((l: any) => ({
      variantId: String(l.variantId ?? ""),
      sku: l.sku ?? "",
      storeId: String(l.storeId ?? ""),
      onHand: l.onHand ?? 0,
      averageCost: l.averageCost ?? 0,
      totalValue: (l.onHand ?? 0) * (l.averageCost ?? 0),
    }));
  }

  async marginAnalysis(params: ReportParams) {
    const orders = await this.orderModel
      .find({ ...this.scopeFilter(params), ...this.dateFilter(params) })
      .exec();
    const byVariant = new Map<string, Record<string, unknown>>();
    for (const o of orders as any[]) {
      for (const line of o.lines ?? []) {
        const key = String(line.variantId ?? "");
        const row = byVariant.get(key) ?? {
          variantId: key,
          sku: line.sku ?? "",
          revenue: 0,
          costOfGoodsSold: 0,
          grossMargin: 0,
        };
        row.revenue = (row.revenue as number) + (line.lineTotal ?? 0);
        row.costOfGoodsSold =
          (row.costOfGoodsSold as number) +
          (line.unitCost ?? 0) * (line.qty ?? 0);
        row.grossMargin =
          (row.revenue as number) - (row.costOfGoodsSold as number);
        byVariant.set(key, row);
      }
    }
    return [...byVariant.values()];
  }

  async deliveryCost(params: ReportParams) {
    const orders = await this.orderModel
      .find({ ...this.scopeFilter(params), ...this.dateFilter(params) })
      .exec();
    return orders.map((o: any) => ({
      orderId: String(o._id),
      deliveryFee: o.deliveryFee ?? 0,
      actualDeliveryCost: o.actualDeliveryCost ?? 0,
      delta: (o.deliveryFee ?? 0) - (o.actualDeliveryCost ?? 0),
    }));
  }

  async transferSummary(params: ReportParams) {
    const transfers = await this.transferModel
      .find({ ...this.dateFilter(params) })
      .exec();
    const rows: Record<string, unknown>[] = [];
    for (const t of transfers as any[]) {
      for (const line of t.lines ?? []) {
        rows.push({
          transferId: String(t._id),
          fromStoreId: String(t.fromStoreId ?? ""),
          toStoreId: String(t.toStoreId ?? ""),
          variantId: String(line.variantId ?? ""),
          qty: line.qty ?? 0,
          transferredAt: t.shippedAt ?? t.createdAt,
          status: t.status ?? "",
        });
      }
    }
    return rows;
  }
}
