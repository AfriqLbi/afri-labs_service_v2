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
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
} from "@nestjs/swagger";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Segment, SegmentDocument } from "../schemas/segment.schema";
import { SegmentResolverService } from "../services/segment-resolver.service";
import { CurrentUser } from "../../../core/scope/current-user.decorator";
import { ScopeContext } from "../../../shared/types/scope-context.types";
import { CreateSegmentDto, UpdateSegmentDto } from "../dto/segment.dto";

/**
 * SegmentsController – segment CRUD + preview.
 * DELETE returns HTTP 405 (Requirement 57.3).
 * Requirements: 43.4
 */
@ApiTags("Newsletter Segments")
@Controller("segments")
export class SegmentsController {
  constructor(
    @InjectModel(Segment.name)
    private readonly segmentModel: Model<SegmentDocument>,
    private readonly segmentResolver: SegmentResolverService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Create a filter-rule segment" })
  @ApiCreatedResponse({ description: "Segment created" })
  create(@Body() dto: CreateSegmentDto, @CurrentUser() ctx: ScopeContext) {
    return this.segmentModel.create({
      name: dto.name,
      companyId: new Types.ObjectId(dto.companyId ?? ctx.companyId),
      description: dto.description ?? null,
      filters: dto.filters ?? [],
      createdBy: new Types.ObjectId(ctx.userId),
    });
  }

  @Get(":id")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Get a segment by id" })
  async findOne(@Param("id") id: string) {
    return this.segmentModel.findById(id).exec();
  }

  @Patch(":id")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Update a segment" })
  async update(@Param("id") id: string, @Body() dto: UpdateSegmentDto) {
    return this.segmentModel
      .findByIdAndUpdate(id, { $set: dto }, { new: true })
      .exec();
  }

  @Get(":id/preview")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Preview the recipients a segment resolves to" })
  preview(@Param("id") id: string) {
    return this.segmentResolver.preview(id);
  }

  @Delete(":id")
  @ApiOperation({ summary: "Not allowed — segments cannot be hard-deleted" })
  methodNotAllowed(): never {
    throw new MethodNotAllowedException(
      "Hard delete is not supported for segments",
    );
  }
}
