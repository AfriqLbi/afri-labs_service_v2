import { Body, Controller, HttpCode, HttpStatus, Post } from "@nestjs/common";
import {
  ApiTags,
  ApiOperation,
  ApiCreatedResponse,
} from "@nestjs/swagger";
import { Public } from "../../shared/decorators/public.decorator";
import { PaymentRouter } from "./payment-router.service";
import { InitializePaymentDto } from "./dto/initialize-payment.dto";

/**
 * Storefront checkout compatibility endpoint (v1 shape under /api/v1):
 *   POST /payments/initialize → { checkoutUrl, reference, provider, currency }
 *
 * Public so guest checkout can request a hosted URL; the order id is an
 * unguessable ObjectId, and confirmation still arrives exclusively via the
 * signature-verified gateway webhook.
 */
@ApiTags("Payments")
@Controller("payments")
export class PaymentsInitController {
  constructor(private readonly paymentRouter: PaymentRouter) {}

  @Public()
  @Post("initialize")
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "Create a hosted checkout URL for an order",
    description:
      "Selects the gateway by order currency and Country.gatewayPriority. Never confirms payment — only webhooks do.",
  })
  @ApiCreatedResponse({
    description: "Hosted checkout URL and gateway reference",
  })
  initialize(@Body() dto: InitializePaymentDto) {
    return this.paymentRouter.initializeForOrder(dto.orderId, dto.provider);
  }
}
