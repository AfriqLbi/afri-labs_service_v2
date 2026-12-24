import { Injectable, NotFoundException, MethodNotAllowedException } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Lookbook, LookbookDocument } from "./schemas/lookbook.schema";
import { CreateLookbookDto } from "./dto/create-lookbook.dto";
import { UpdateLookbookDto } from "./dto/update-lookbook.dto";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { ErrorCode } from "../../shared/types/error-codes";

@Injectable()
export class LookbooksService {
  constructor(
    @InjectModel(Lookbook.name)
    private readonly lookbookModel: Model<LookbookDocument>,
  ) {}

  async create(dto: CreateLookbookDto, ctx: ScopeContext): Promise<LookbookDocument> {
    const doc = await this.lookbookModel.create({
      companyId: new Types.ObjectId(dto.companyId),
      countryId: new Types.ObjectId(dto.countryId),
      title: dto.title,
      description: dto.description ?? null,
      coverImageUrl: dto.coverImageUrl ?? null,
      productIds: (dto.productIds ?? []).map((id) => new Types.ObjectId(id)),
      status: dto.status ?? "draft",
      publishedAt: dto.status === "published" ? new Date() : null,
    });
    void ctx;
    return doc;
  }

  async findAll(opts: {
    countryId?: string;
    status?: string;
    limit: number;
    skip: number;
  }): Promise<LookbookDocument[]> {
    const filter: Record<string, unknown> = {};

    if (opts.countryId) {
      filter["countryId"] = new Types.ObjectId(opts.countryId);
    }

    // Default to published for public reads; pass status explicitly to override
    filter["status"] = opts.status ?? "published";

    return this.lookbookModel
      .find(filter)
      .sort({ publishedAt: -1, createdAt: -1 })
      .skip(opts.skip)
      .limit(opts.limit)
      .exec();
  }

  async findById(id: string): Promise<LookbookDocument> {
    const doc = await this.lookbookModel.findById(id).exec();
    if (!doc) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Lookbook ${id} not found`,
      });
    }
    return doc;
  }

  async update(
    id: string,
    dto: UpdateLookbookDto,
    ctx: ScopeContext,
  ): Promise<LookbookDocument> {
    void ctx;
    const existing = await this.findById(id);

    const updates: Record<string, unknown> = {};

    if (dto.title !== undefined) updates["title"] = dto.title;
    if (dto.description !== undefined) updates["description"] = dto.description;
    if (dto.coverImageUrl !== undefined) updates["coverImageUrl"] = dto.coverImageUrl;
    if (dto.productIds !== undefined) {
      updates["productIds"] = dto.productIds.map((pid) => new Types.ObjectId(pid));
    }
    if (dto.status !== undefined) {
      updates["status"] = dto.status;
      // Set publishedAt when transitioning to published for the first time
      if (dto.status === "published" && !existing.publishedAt) {
        updates["publishedAt"] = new Date();
      }
    }

    const doc = await this.lookbookModel
      .findByIdAndUpdate(id, { $set: updates }, { new: true })
      .exec();

    if (!doc) throw new NotFoundException("Lookbook not found after update");
    return doc;
  }

  deleteNotAllowed(): never {
    throw new MethodNotAllowedException("Lookbooks cannot be deleted; set status to archived instead");
  }
}
