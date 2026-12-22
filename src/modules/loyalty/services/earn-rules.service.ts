import { Injectable, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { EarnRule, EarnRuleDocument } from "../schemas/earn-rule.schema";
import { CreateEarnRuleDto } from "../dto/create-earn-rule.dto";

@Injectable()
export class EarnRulesService {
  constructor(
    @InjectModel(EarnRule.name)
    private readonly earnRuleModel: Model<EarnRuleDocument>,
  ) {}

  async create(dto: CreateEarnRuleDto): Promise<EarnRuleDocument> {
    return this.earnRuleModel.create({
      storeId: dto.storeId ? new Types.ObjectId(dto.storeId) : null,
      countryId: dto.countryId ? new Types.ObjectId(dto.countryId) : null,
      triggerEvent: dto.triggerEvent,
      pointsPerMinorUnit: dto.pointsPerMinorUnit ?? null,
      fixedPoints: dto.fixedPoints ?? null,
      isActive: dto.isActive ?? true,
    });
  }

  async findAll(): Promise<EarnRuleDocument[]> {
    return this.earnRuleModel.find().exec();
  }

  async update(
    id: string,
    dto: CreateEarnRuleDto,
  ): Promise<EarnRuleDocument> {
    const rule = await this.earnRuleModel
      .findByIdAndUpdate(id, { $set: dto }, { new: true })
      .exec();
    if (!rule) throw new NotFoundException("Earn rule not found");
    return rule;
  }
}
