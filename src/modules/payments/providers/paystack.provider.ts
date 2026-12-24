import * as crypto from "crypto";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import axios from "axios";
import {
  InitiateParams,
  InitiateResult,
  PaymentProvider,
  PaymentProviderName,
  RefundResult,
  VerifyResult,
  WebhookEvent,
  WebhookVerificationError,
} from "../payment-provider.interface";

/** Minimal HTTP client type — matches axios and allows injection of test stubs. */
export type HttpClient = (
  url: string,
  options: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{ data: unknown }>;

/** Default production HTTP client backed by axios. */
const defaultHttpClient: HttpClient = async (
  url,
  { method, headers, body },
) => {
  const response = await axios.request<unknown>({
    url,
    method: method as "GET" | "POST",
    headers,
    data: body ? JSON.parse(body) : undefined,
  });
  // Wrap so callers receive `{ data: <axios response body> }`
  return { data: response.data };
};

/**
 * Paystack adapter — implements {@link PaymentProvider}.
 *
 * Monetary amounts follow the project convention: non-negative integers in
 * minor currency units (kobo for NGN, etc.).
 *
 * Config keys consumed:
 *   paystack.secretKey      — env PAYSTACK_SECRET_KEY
 *   paystack.webhookSecret  — env PAYSTACK_WEBHOOK_SECRET
 *
 * Validates: Requirement 28.2
 */
@Injectable()
export class PaystackProvider implements PaymentProvider {
  readonly name: PaymentProviderName = "paystack";

  private readonly secretKey: string;
  private readonly webhookSecret: string;
  // defaultHttpClient is assigned here, not via DI, to avoid NestJS trying
  // to resolve the HttpClient function-type parameter as a provider token.
  http: HttpClient = defaultHttpClient;

  constructor(private readonly config: ConfigService) {
    this.secretKey = this.config.get<string>("paystack.secretKey") ?? "";
    this.webhookSecret =
      this.config.get<string>("paystack.webhookSecret") ?? "";
  }

  // ─── initiate ─────────────────────────────────────────────────────────────

  async initiate(params: InitiateParams): Promise<InitiateResult> {
    const response = await this.http(
      "https://api.paystack.co/transaction/initialize",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.secretKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          amount: params.amountMinorUnits,
          email: params.customerEmail,
          reference: params.orderId,
          currency: params.currency,
          callback_url: params.returnUrl,
          metadata: params.metadata,
        }),
      },
    );

    const body = response.data as {
      data: { reference: string; authorization_url: string };
    };

    return {
      reference: body.data.reference,
      paymentUrl: body.data.authorization_url,
    };
  }

  // ─── verify ───────────────────────────────────────────────────────────────

  async verify(reference: string): Promise<VerifyResult> {
    const response = await this.http(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${this.secretKey}`,
        },
      },
    );

    const body = response.data as {
      data: {
        reference: string;
        status: string;
        amount: number;
        currency: string;
        paid_at?: string;
      };
    };

    return {
      reference: body.data.reference,
      status: this.mapStatus(body.data.status),
      amountMinorUnits: body.data.amount,
      currency: body.data.currency,
      paidAt: body.data.paid_at ? new Date(body.data.paid_at) : undefined,
    };
  }

  // ─── refund ───────────────────────────────────────────────────────────────

  async refund(
    reference: string,
    amountMinorUnits: number,
  ): Promise<RefundResult> {
    const response = await this.http("https://api.paystack.co/refund", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        transaction: reference,
        amount: amountMinorUnits,
      }),
    });

    const body = response.data as {
      data: { transaction: { reference: string } };
    };

    return {
      refundReference: body.data.transaction.reference,
      status: "pending",
      amountMinorUnits,
    };
  }

  // ─── parseWebhook ─────────────────────────────────────────────────────────

  async parseWebhook(
    payload: Buffer,
    signature: string,
  ): Promise<WebhookEvent> {
    const expected = crypto
      .createHmac("sha512", this.webhookSecret)
      .update(payload)
      .digest("hex");

    let signaturesMatch = false;
    try {
      signaturesMatch = crypto.timingSafeEqual(
        Buffer.from(expected, "hex"),
        Buffer.from(signature, "hex"),
      );
    } catch {
      // Buffer lengths differ — definite mismatch
      signaturesMatch = false;
    }

    if (!signaturesMatch) {
      throw new WebhookVerificationError();
    }

    const data = JSON.parse(payload.toString("utf8")) as {
      event: string;
      data: {
        reference: string;
        status: string;
        amount: number;
        currency: string;
        metadata?: Record<string, unknown>;
      };
    };

    return {
      event: data.event,
      reference: data.data.reference,
      status: this.mapWebhookStatus(data.data.status),
      amountMinorUnits: data.data.amount,
      currency: data.data.currency,
      metadata: data.data.metadata ?? {},
    };
  }

  // ─── helpers ──────────────────────────────────────────────────────────────

  private mapStatus(
    paystackStatus: string,
  ): "succeeded" | "failed" | "pending" {
    switch (paystackStatus) {
      case "success":
        return "succeeded";
      case "failed":
      case "abandoned":
        return "failed";
      default:
        return "pending";
    }
  }

  private mapWebhookStatus(
    paystackStatus: string,
  ): "succeeded" | "failed" | "disputed" {
    switch (paystackStatus) {
      case "success":
        return "succeeded";
      case "failed":
      case "abandoned":
        return "failed";
      default:
        return "failed";
    }
  }
}
