import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Order, OrderDocument } from "../orders/schemas/order.schema";
import {
  StoreProduct,
  StoreProductDocument,
} from "../catalogue/schemas/store-product.schema";
import {
  MasterProduct,
  MasterProductDocument,
} from "../catalogue/schemas/master-product.schema";
import {
  StockLevel,
  StockLevelDocument,
} from "../inventory/schemas/stock-level.schema";
import { Store, StoreDocument } from "../organisation/schemas/store.schema";
import { ScopeContext } from "../../shared/types/scope-context.types";

const PAID_STATUSES = [
  "paid",
  "confirmed",
  "in_production",
  "ready",
  "packed",
  "shipped",
  "delivered",
  "completed",
];

type OrderFilter = Record<string, unknown>;

@Injectable()
export class AnalyticsService {
  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(StoreProduct.name)
    private readonly storeProductModel: Model<StoreProductDocument>,
    @InjectModel(MasterProduct.name)
    private readonly masterProductModel: Model<MasterProductDocument>,
    @InjectModel(StockLevel.name)
    private readonly stockLevelModel: Model<StockLevelDocument>,
    @InjectModel(Store.name) private readonly storeModel: Model<StoreDocument>,
  ) {}

  /** Scope filter: super_admin sees all; staff see only their stores. */
  private orderFilter(ctx: ScopeContext): OrderFilter {
    if (ctx.roles.includes("super_admin")) return {};
    return {
      storeId: {
        $in: ctx.storeIds
          .filter((id) => Types.ObjectId.isValid(id))
          .map((id) => new Types.ObjectId(id)),
      },
    };
  }

  async getDashboardMetrics(ctx: ScopeContext) {
    const base = { ...this.orderFilter(ctx), status: { $in: PAID_STATUSES } };

    const [revenueAgg, orderCount, pendingCount, unitsAgg, lowStockCount] =
      await Promise.all([
        this.orderModel.aggregate([
          { $match: base },
          {
            $group: {
              _id: null,
              total: { $sum: "$total" },
              count: { $sum: 1 },
            },
          },
        ]),
        this.orderModel.countDocuments(this.orderFilter(ctx)),
        this.orderModel.countDocuments({
          ...this.orderFilter(ctx),
          status: "pending_payment",
        }),
        this.orderModel.aggregate([
          { $match: base },
          { $unwind: "$lines" },
          { $group: { _id: null, total: { $sum: "$lines.qty" } } },
        ]),
        this.countLowStock(ctx),
      ]);

    const paidRevenue = revenueAgg[0]?.total ?? 0;
    const paidCount = revenueAgg[0]?.count ?? 0;

    return {
      revenueBase: paidRevenue,
      orderCount,
      unitsSold: unitsAgg[0]?.total ?? 0,
      averageOrderBase: paidCount > 0 ? Math.round(paidRevenue / paidCount) : 0,
      pendingCount,
      lowStockCount,
    };
  }

  async getRevenueSeries(ctx: ScopeContext, months = 7) {
    const from = new Date();
    from.setMonth(from.getMonth() - months + 1);
    from.setDate(1);
    from.setHours(0, 0, 0, 0);

    const result = await this.orderModel.aggregate([
      {
        $match: {
          ...this.orderFilter(ctx),
          status: { $in: PAID_STATUSES },
          createdAt: { $gte: from },
        },
      },
      {
        $group: {
          _id: {
            year: { $year: "$createdAt" },
            month: { $month: "$createdAt" },
          },
          revenue: { $sum: "$total" },
          orders: { $sum: 1 },
        },
      },
      { $sort: { "_id.year": 1, "_id.month": 1 } },
    ]);

    const names = [
      "",
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ];
    return result.map((r) => ({
      month: names[Number(r._id.month)] ?? "",
      year: Number(r._id.year),
      revenue: Number(r.revenue ?? 0),
      orders: Number(r.orders ?? 0),
    }));
  }

  async getCategoryMix(ctx: ScopeContext) {
    const result = await this.orderModel.aggregate([
      { $match: { ...this.orderFilter(ctx), status: { $in: PAID_STATUSES } } },
      { $unwind: "$lines" },
      {
        $addFields: {
          productOid: { $toObjectId: "$lines.storeProductId" },
        },
      },
      {
        $lookup: {
          from: "storeproducts",
          localField: "productOid",
          foreignField: "_id",
          as: "storeProduct",
        },
      },
      { $unwind: { path: "$storeProduct", preserveNullAndEmptyArrays: true } },
      {
        $addFields: {
          masterOid: { $toObjectId: "$storeProduct.masterProductId" },
        },
      },
      {
        $lookup: {
          from: "masterproducts",
          localField: "masterOid",
          foreignField: "_id",
          as: "master",
        },
      },
      { $unwind: { path: "$master", preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: "$master.category",
          revenue: { $sum: { $multiply: ["$lines.unitPrice", "$lines.qty"] } },
        },
      },
      { $sort: { revenue: -1 } },
      { $limit: 6 },
    ]);

    const total = result.reduce((sum, r) => sum + Number(r.revenue ?? 0), 0);
    return result.map((r) => ({
      name: String(r._id ?? "Unknown"),
      value: total > 0 ? Math.round((Number(r.revenue ?? 0) / total) * 100) : 0,
    }));
  }

  async getTopProducts(ctx: ScopeContext, limit = 10) {
    const rows = await this.orderModel.aggregate([
      { $match: { ...this.orderFilter(ctx), status: { $in: PAID_STATUSES } } },
      { $unwind: "$lines" },
      {
        $group: {
          _id: "$lines.storeProductId",
          title: { $first: "$lines.name" },
          revenue: { $sum: { $multiply: ["$lines.unitPrice", "$lines.qty"] } },
          units: { $sum: "$lines.qty" },
        },
      },
      {
        $project: {
          _id: 0,
          productId: { $toString: "$_id" },
          title: 1,
          revenue: 1,
          units: 1,
        },
      },
      { $sort: { revenue: -1 } },
      { $limit: limit },
    ]);

    // Resolve any missing snapshot titles from the catalogue.
    return Promise.all(
      rows.map(async (row) => {
        if (row.title) return row;
        const sp = await this.storeProductModel
          .findById(row.productId)
          .select("name")
          .lean()
          .exec();
        return { ...row, title: sp?.name ?? "Unknown product" };
      }),
    );
  }

  async getLowStockProducts(ctx: ScopeContext, threshold = 5) {
    const levels = await this.stockLevelModel
      .find({
        $expr: {
          $lte: [{ $subtract: ["$onHand", "$reserved"] }, threshold],
        },
      })
      .sort({ onHand: 1 })
      .limit(20)
      .lean<StockLevelDocument[]>()
      .exec();

    return Promise.all(
      levels.map(async (level) => {
        // Look up the StoreProduct associated with this stock level's variantId.
        const variant = await this.storeProductModel
          .findOne({ variants: level.variantId })
          .select("name")
          .lean()
          .exec()
          .catch(() => null);

        const store = await this.storeModel
          .findById(level.storeId)
          .select("name code")
          .lean()
          .exec();

        return {
          _id: String((level as unknown as { _id: Types.ObjectId })._id),
          title: variant?.name ?? `Variant ${String(level.variantId)}`,
          sku: `variant-${String(level.variantId).slice(-6)}`,
          stock: level.onHand ?? 0,
          reserved: level.reserved ?? 0,
          available: Math.max(0, (level.onHand ?? 0) - (level.reserved ?? 0)),
          storeName: store?.name ?? store?.code ?? "",
        };
      }),
    );
  }

  private async countLowStock(ctx: ScopeContext): Promise<number> {
    const filter: Record<string, unknown> = {
      $expr: { $lte: [{ $subtract: ["$onHand", "$reserved"] }, 5] },
    };
    if (!ctx.roles.includes("super_admin") && ctx.storeIds.length > 0) {
      filter["storeId"] = {
        $in: ctx.storeIds
          .filter((id) => Types.ObjectId.isValid(id))
          .map((id) => new Types.ObjectId(id)),
      };
    }
    return this.stockLevelModel.countDocuments(filter).exec();
  }
}
