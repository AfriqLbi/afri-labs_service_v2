import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from "@nestjs/common";
import { ApiTags, ApiOperation, ApiCreatedResponse } from "@nestjs/swagger";
import { Public } from "../../shared/decorators/public.decorator";
import { PaymentRouter } from "./payment-router.service";
import { InitializePaymentDto } from "./dto/initialize-payment.dto";

/**
 * Storefront checkout compatibility endpoints (v1 shape under /api/v1):
 *   POST /payments/initialize → { checkoutUrl, reference, provider, currency }
 *   POST /orders/:id/pay      → { checkoutUrl, reference, provider, currency }
 *
 * Both are public so guest checkout can request a hosted URL. Payment
 * confirmation still arrives exclusively via the signature-verified gateway
 * webhook.
 */
@ApiTags("Payments")
@Controller()
export class PaymentsInitController {
  constructor(private readonly paymentRouter: PaymentRouter) {}

  @Public()
  @Post("payments/initialize")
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

  /**
   * POST /api/v1/orders/:id/pay — v1-compatible alias for payments/initialize.
   *
   * Allows the storefront to request a hosted checkout URL using the order
   * ObjectId directly (no separate orderId body field required).
   */
  @Public()
  @Post("orders/:id/pay")
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "Get a hosted payment URL for an existing order (v1 compat)",
  })
  @ApiCreatedResponse({ description: "Hosted checkout URL" })
  payOrder(@Param("id") id: string, @Body() body: { provider?: string }) {
    return this.paymentRouter.initializeForOrder(
      id,
      body.provider as "paystack" | "flutterwave" | "stripe" | undefined,
    );
  }
}
