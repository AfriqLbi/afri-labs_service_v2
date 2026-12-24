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
  ApiAcceptedResponse,
  ApiCreatedResponse,
  ApiOkResponse,
} from "@nestjs/swagger";
import { NewsletterCampaignsService } from "../services/newsletter-campaigns.service";
import { CurrentUser } from "../../../core/scope/current-user.decorator";
import { ScopeContext } from "../../../shared/types/scope-context.types";
import {
  CreateCampaignDto,
  UpdateCampaignDto,
  ScheduleCampaignDto,
} from "../dto/campaign.dto";

/**
 * NewsletterCampaignsController – campaign CRUD and send/cancel/schedule.
 * DELETE returns HTTP 405 (Requirement 57.3).
 * Requirements: 42.3, 42.6, 42.7
 */
@ApiTags("Newsletter Campaigns")
@Controller("campaigns")
export class NewsletterCampaignsController {
  constructor(private readonly campaignsService: NewsletterCampaignsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Create a draft campaign" })
  @ApiCreatedResponse({ description: "Campaign created" })
  create(@Body() dto: CreateCampaignDto, @CurrentUser() ctx: ScopeContext) {
    return this.campaignsService.createCampaign(
      {
        name: dto.name,
        subject: dto.subject,
        htmlBody: dto.htmlBody,
        templateType: dto.templateType,
        segmentId: dto.segmentId ?? null,
        storeId: dto.storeId ?? null,
        countryId: dto.countryId ?? null,
        companyId: dto.companyId,
      },
      ctx,
    );
  }

  @Get()
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "List campaigns within the caller's scope" })
  findAll(@CurrentUser() ctx: ScopeContext) {
    return this.campaignsService.findAll(ctx);
  }

  @Get(":id")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Get a campaign by id" })
  findOne(@Param("id") id: string) {
    return this.campaignsService.findById(id);
  }

  @Patch(":id")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Update editable campaign fields" })
  async update(@Param("id") id: string, @Body() dto: UpdateCampaignDto) {
    const campaign = await this.campaignsService.findById(id);
    Object.assign(campaign, dto);
    await campaign.save();
    return campaign;
  }

  @Post(":id/schedule")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Schedule a campaign for future batch dispatch" })
  @ApiOkResponse({ description: "Campaign scheduled" })
  schedule(@Param("id") id: string, @Body() dto: ScheduleCampaignDto) {
    return this.campaignsService.scheduleCampaign(
      id,
      new Date(dto.scheduledAt),
    );
  }

  @Post(":id/send")
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Trigger immediate batch dispatch" })
  @ApiAcceptedResponse({ description: "Campaign send enqueued" })
  send(@Param("id") id: string) {
    return this.campaignsService.triggerSend(id);
  }

  @Post(":id/cancel")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Cancel a draft or scheduled campaign" })
  cancel(@Param("id") id: string) {
    return this.campaignsService.cancelCampaign(id);
  }

  @Delete(":id")
  @ApiOperation({ summary: "Not allowed — campaigns cannot be hard-deleted" })
  methodNotAllowed(): never {
    throw new MethodNotAllowedException(
      "Hard delete is not supported for campaigns",
    );
  }
}
