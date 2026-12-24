import { Injectable, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { SizeChart, SizeChartDocument } from "./schemas/size-chart.schema";

@Injectable()
export class SizeChartService {
  constructor(
    @InjectModel(SizeChart.name)
    private readonly sizeChartModel: Model<SizeChartDocument>,
  ) {}

  /** Create or replace the size chart for a country (+optional category). */
  async upsertChart(dto: {
    countryId: string;
    category?: string | null;
    attributes: {
      key: string;
      label: string;
      options: {
        value: string;
        label: string;
        sortOrder?: number;
        measurementMinCm?: number | null;
        measurementMaxCm?: number | null;
      }[];
    }[];
  }): Promise<SizeChartDocument> {
    return this.sizeChartModel.findOneAndUpdate(
      {
        countryId: new Types.ObjectId(dto.countryId),
        category: dto.category ?? null,
      },
      { $set: { attributes: dto.attributes, isActive: true } },
      { upsert: true, new: true },
    ).exec() as Promise<SizeChartDocument>;
  }

  /** Get the chart for a country, optionally narrowed by category. */
  async getChart(
    countryId: string,
    category?: string,
  ): Promise<SizeChartDocument | null> {
    // Prefer the category-specific chart, fall back to the country-wide one.
    if (category) {
      const specific = await this.sizeChartModel
        .findOne({
          countryId: new Types.ObjectId(countryId),
          category,
          isActive: true,
        })
        .exec();
      if (specific) return specific;
    }

    return this.sizeChartModel
      .findOne({
        countryId: new Types.ObjectId(countryId),
        category: null,
        isActive: true,
      })
      .exec();
  }

  /**
   * Validate a variant's attributes map against the country's chart.
   * Returns a list of human-readable problems; empty means valid.
   *
   * When no chart exists for the country, validation is skipped (returns [])
   * — stores without a configured chart keep the free-form behaviour.
   */
  async validateAttributes(
    countryId: string,
    attributes: Record<string, string>,
    category?: string,
  ): Promise<string[]> {
    if (!attributes || Object.keys(attributes).length === 0) return [];

    const chart = await this.getChart(countryId, category);
    if (!chart) return [];

    const problems: string[] = [];

    for (const [key, value] of Object.entries(attributes)) {
      const axis = chart.attributes.find((a) => a.key === key);

      if (!axis) {
        problems.push(
          `Attribute "${key}" is not defined in the size chart for this country`,
        );
        continue;
      }

      const match = axis.options.find(
        (o) => o.value.toLowerCase() === String(value).toLowerCase(),
      );

      if (!match) {
        const allowed = axis.options.map((o) => o.value).join(", ");
        problems.push(
          `Attribute "${key}" value "${value}" is not in the allowed set [${allowed}]`,
        );
      }
    }

    return problems;
  }

  async assertChartExists(countryId: string): Promise<SizeChartDocument> {
    const doc = await this.getChart(countryId);
    if (!doc) throw new NotFoundException("Size chart not found");
    return doc;
  }
}
