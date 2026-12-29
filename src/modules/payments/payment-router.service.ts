import { Injectable, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { ConfigService } from "@nestjs/config";
import { Model } from "mongoose";
import {
  Country,
  CountryDocument,
} from "../organisation/schemas/country.schema";
import { Order, OrderDocument } from "../orders/schemas/order.schema";
import { User, UserDocument } from "../auth/schemas/user.schema";
import { PaymentsService } from "./payments.service";
import type { PaymentProviderName } from "./payment-provider.interface";

/**
 * PaymentRouter — v1-compatible gateway selection for order checkout.
 *
 * Currency support rules:
 *   Paystack accepts NGN and USD only.
 *   Stripe (when STRIPE_ENABLED=true) handles USD/GBP/EUR/CAD.
 *   Flutterwave handles every remaining currency, including GHS/KES/ZAR.
 *
 * Selection order: caller hint (when the currency is supported) → the
 * Country's gatewayPriority list → Flutterwave multi-currency fallback.
 * This method only creates a hosted checkout URL; webhooks remain the sole
 * source of payment confirmation.
 */
@Injectable()
export class PaymentRouter {
  private static readonly PAYSTACK_CURRENCIES = new Set(["NGN", "USD"]);
  private static readonly STRIPE_CURRENCIES = new Set([
    "USD",
    "GBP",
    "EUR",
    "CAD",
  ]);

  constructor(
    private readonly paymentsService: PaymentsService,
    private readonly configService: ConfigService,
    @InjectModel(Country.name)
    private readonly countryModel: Model<CountryDocument>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {}

  selectProvider(
    currency: string,
    hint: PaymentProviderName | undefined,
    gatewayPriority: string[] | undefined,
  ): PaymentProviderName {
    const stripeEnabled =
      this.configService.get<string>("stripeEnabled") === "true";

    const candidates: PaymentProviderName[] = [];
    if (hint) candidates.push(hint);
    for (const name of gatewayPriority ?? []) {
      if (name === "paystack" || name === "flutterwave" || name === "stripe") {
        candidates.push(name as PaymentProviderName);
      }
    }
    candidates.push("flutterwave");

    for (const name of candidates) {
      if (name === "paystack" && PaymentRouter.PAYSTACK_CURRENCIES.has(currency)) {
        return "paystack";
      }
      if (
        name === "stripe" &&
        stripeEnabled &&
        PaymentRouter.STRIPE_CURRENCIES.has(currency)
      ) {
        return "stripe";
      }
      if (name === "flutterwave") return "flutterwave";
    }
    return "flutterwave";
  }

  /** Create a hosted checkout session for an existing order. */
  async initializeForOrder(
    orderId: string,
    providerHint?: PaymentProviderName,
  ): Promise<{
    checkoutUrl?: string;
    clientSecret?: string;
    reference: string;
    provider: string;
    currency: string;
  }> {
    const order = await this.orderModel.findById(orderId).exec();
    if (!order) {
      throw new NotFoundException({
        code: "NOT_FOUND",
        message: `Order ${orderId} not found`,
      });
    }

    const country = await this.countryModel.findById(order.countryId).exec();
    if (!country) {
      throw new NotFoundException({
        code: "NOT_FOUND",
        message: `Country not found for order ${orderId}`,
      });
    }

    const provider = this.selectProvider(
      country.currency,
      providerHint,
      country.gatewayPriority,
    );

    let customerEmail = order.guestEmail ?? null;
    if (!customerEmail && order.customerId) {
      const user = await this.userModel.findById(order.customerId).exec();
      customerEmail = (user as UserDocument | null)?.email ?? null;
    }

    const frontendUrl = this.configService.get<string>("frontendUrl") ?? "";
    const result = await this.paymentsService.initiatePayment(
      {
        orderId,
        storeId: String(order.storeId),
        countryId: String(order.countryId),
        amountMinorUnits: order.total,
        customerEmail: customerEmail ?? "guest@labiafrica.com",
        returnUrl: `${frontendUrl}/checkout/confirm`,
        metadata: {
          orderNumber: order.orderNumber,
          storeId: String(order.storeId),
          countryId: String(order.countryId),
        },
      },
      provider,
    );

    return {
      checkoutUrl: result.paymentUrl,
      clientSecret: result.clientSecret,
      reference: result.payment?.reference ?? "",
      provider,
      currency: country.currency,
    };
  }
}
