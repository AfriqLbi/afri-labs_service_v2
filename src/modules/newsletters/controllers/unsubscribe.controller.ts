import { Controller, Get, HttpCode, HttpStatus, Query } from "@nestjs/common";
import { UnsubscribeService } from "../unsubscribe/unsubscribe.service";
import { Public } from "../../../shared/decorators/public.decorator";

/**
 * UnsubscribeController – one-click unsubscribe endpoint.
 * Requirements: 44.1–44.4
 */
@Controller()
export class UnsubscribeController {
  constructor(private readonly unsubscribeService: UnsubscribeService) {}

  @Public()
  @Get("unsubscribe")
  @HttpCode(HttpStatus.OK)
  async unsubscribe(@Query("token") token: string) {
    await this.unsubscribeService.processUnsubscribe(token);
    return { message: "Unsubscribed successfully" };
  }
}
