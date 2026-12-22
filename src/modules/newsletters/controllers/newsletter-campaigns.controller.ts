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
import { NewsletterCampaignsService } from "../services/newsletter-campaigns.service";
import { CurrentUser } from "../../../core/scope/current-user.decorator";
import { ScopeContext } from "../../../shared/types/scope-context.types";

/**
 * NewsletterCampaignsController – campaign CRUD and send/cancel.
 * DELETE returns HTTP 405 (Requirement 57.3).
 * Requirements: 42.3, 42.6, 42.7
 */
@Controller("api/v1/campaigns")
export class NewsletterCampaignsController {
  constructor(private readonly campaignsService: NewsletterCampaignsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@Body() dto: any, @CurrentUser() ctx: ScopeContext) {
    return this.campaignsService.createCampaign(dto, ctx);
  }

  @Get()
  findAll(@CurrentUser() ctx: ScopeContext) {
    return this.campaignsService.findAll(ctx);
  }

  @Get(":id")
  findOne(@Param("id") id: string) {
    return this.campaignsService.findById(id);
  }

  @Patch(":id")
  update(@Param("id") id: string, @Body() dto: any) {
    return this.campaignsService.findById(id).then(async (c) => {
      Object.assign(c, dto);
      await c.save();
      return c;
    });
  }

  @Post(":id/send")
  @HttpCode(HttpStatus.ACCEPTED)
  send(@Param("id") id: string) {
    return this.campaignsService.triggerSend(id);
  }

  @Post(":id/cancel")
  @HttpCode(HttpStatus.OK)
  cancel(@Param("id") id: string) {
    return this.campaignsService.cancelCampaign(id);
  }

  @Delete(":id")
  methodNotAllowed(): never {
    throw new MethodNotAllowedException(
      "Hard delete is not supported for campaigns",
    );
  }
}
