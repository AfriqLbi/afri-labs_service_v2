import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  MethodNotAllowedException,
  Param,
  Patch,
  Post,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Segment, SegmentDocument } from "../schemas/segment.schema";
import { SegmentResolverService } from "../services/segment-resolver.service";
import { CurrentUser } from "../../../core/scope/current-user.decorator";
import { ScopeContext } from "../../../shared/types/scope-context.types";

/**
 * SegmentsController – segment CRUD + preview.
 * DELETE returns HTTP 405 (Requirement 57.3).
 * Requirements: 43.4
 */
@Controller("api/v1/segments")
export class SegmentsController {
  constructor(
    @InjectModel(Segment.name)
    private readonly segmentModel: Model<SegmentDocument>,
    private readonly segmentResolver: SegmentResolverService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@Body() dto: any, @CurrentUser() ctx: ScopeContext) {
    return this.segmentModel.create({
      name: dto.name,
      companyId: new Types.ObjectId(dto.companyId ?? ctx.companyId),
      description: dto.description ?? null,
      filters: dto.filters ?? [],
      createdBy: new Types.ObjectId(ctx.userId),
    });
  }

  @Get(":id")
  async findOne(@Param("id") id: string) {
    const segment = await this.segmentModel.findById(id).exec();
    return segment;
  }

  @Patch(":id")
  async update(@Param("id") id: string, @Body() dto: any) {
    const segment = await this.segmentModel
      .findByIdAndUpdate(id, { $set: dto }, { new: true })
      .exec();
    return segment;
  }

  @Get(":id/preview")
  preview(@Param("id") id: string) {
    return this.segmentResolver.preview(id);
  }

  @Delete(":id")
  methodNotAllowed(): never {
    throw new MethodNotAllowedException(
      "Hard delete is not supported for segments",
    );
  }
}
