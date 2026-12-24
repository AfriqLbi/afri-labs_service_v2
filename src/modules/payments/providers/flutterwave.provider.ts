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

/** Minimal HTTP client type — mirrors the Paystack provider for test injection. */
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
  return { data: response.data };
};

/**
 * Flutterwave adapter — implements {@link PaymentProvider}.
 *
 * Flutterwave's API uses decimal major-unit amounts (e.g. 1000.00 NGN).
 * All conversions between minor units (project convention) and major units
 * (Flutterwave API) divide/multiply by 100. `Math.round` is applied when
 * converting back to avoid floating-point drift.
 *
 * Config keys consumed:
 *   flutterwave.secretKey      — env FLUTTERWAVE_SECRET_KEY
 *   flutterwave.webhookSecret  — env FLUTTERWAVE_WEBHOOK_SECRET
 *
 * Webhook verification uses the `verif-hash` header (passed as `signature`).
 * The header value is compared with the stored webhook secret using
 * `crypto.timingSafeEqual` after encoding both as UTF-8 buffers.
 *
 * Validates: Requirement 28.2
 */
@Injectable()
export class FlutterwaveProvider implements PaymentProvider {
  readonly name: PaymentProviderName = "flutterwave";

  private readonly secretKey: string;
  private readonly webhookSecret: string;
  http: HttpClient = defaultHttpClient;

  constructor(private readonly config: ConfigService) {
    this.secretKey = this.config.get<string>("flutterwave.secretKey") ?? "";
    this.webhookSecret =
      this.config.get<string>("flutterwave.webhookSecret") ?? "";
  }

  // ─── initiate ─────────────────────────────────────────────────────────────

  async initiate(params: InitiateParams): Promise<InitiateResult> {
    const majorAmount = params.amountMinorUnits / 100;

    const response = await this.http(
      "https://api.flutterwave.com/v3/payments",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.secretKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          tx_ref: params.orderId,
          amount: majorAmount,
          currency: params.currency,
          redirect_url: params.returnUrl,
          customer: { email: params.customerEmail },
          meta: params.metadata,
        }),
      },
    );

    const body = response.data as { data: { link: string } };

    return {
      reference: params.orderId,
      paymentUrl: body.data.link,
    };
  }

  // ─── verify ───────────────────────────────────────────────────────────────

  async verify(reference: string): Promise<VerifyResult> {
    const response = await this.http(
      `https://api.flutterwave.com/v3/transactions/${encodeURIComponent(reference)}/verify`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${this.secretKey}`,
        },
      },
    );

    const body = response.data as {
      data: {
        tx_ref: string;
        status: string;
        amount: number;
        currency: string;
        created_at?: string;
      };
    };

    return {
      reference: body.data.tx_ref,
      status: this.mapStatus(body.data.status),
      amountMinorUnits: Math.round(body.data.amount * 100),
      currency: body.data.currency,
      paidAt: body.data.created_at ? new Date(body.data.created_at) : undefined,
    };
  }

  // ─── refund ───────────────────────────────────────────────────────────────

  async refund(
    reference: string,
    amountMinorUnits: number,
  ): Promise<RefundResult> {
    const response = await this.http(
      `https://api.flutterwave.com/v3/transactions/${encodeURIComponent(reference)}/refunds`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.secretKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          amount: amountMinorUnits / 100,
        }),
      },
    );

    const body = response.data as { data: { id: number | string } };

    return {
      refundReference: String(body.data.id),
      status: "pending",
      amountMinorUnits,
    };
  }

  // ─── parseWebhook ─────────────────────────────────────────────────────────

  async parseWebhook(
    payload: Buffer,
    signature: string,
  ): Promise<WebhookEvent> {
    // Flutterwave uses a plain equality check on the verif-hash header.
    // timingSafeEqual prevents timing attacks while comparing UTF-8 buffers.
    const secretBuf = Buffer.from(this.webhookSecret, "utf8");
    const sigBuf = Buffer.from(signature, "utf8");

    let signaturesMatch = false;
    try {
      signaturesMatch =
        secretBuf.length === sigBuf.length &&
        crypto.timingSafeEqual(secretBuf, sigBuf);
    } catch {
      signaturesMatch = false;
    }

    if (!signaturesMatch) {
      throw new WebhookVerificationError();
    }

    const data = JSON.parse(payload.toString("utf8")) as {
      event: string;
      data: {
        tx_ref: string;
        status: string;
        amount: number;
        currency: string;
        meta?: Record<string, unknown>;
      };
    };

    return {
      event: data.event,
      reference: data.data.tx_ref,
      status: this.mapWebhookStatus(data.data.status),
      amountMinorUnits: Math.round(data.data.amount * 100),
      currency: data.data.currency,
      metadata: data.data.meta ?? {},
    };
  }

  // ─── helpers ──────────────────────────────────────────────────────────────

  private mapStatus(fwStatus: string): "succeeded" | "failed" | "pending" {
    switch (fwStatus) {
      case "successful":
        return "succeeded";
      case "failed":
        return "failed";
      default:
        return "pending";
    }
  }

  private mapWebhookStatus(
    fwStatus: string,
  ): "succeeded" | "failed" | "disputed" {
    switch (fwStatus) {
      case "successful":
        return "succeeded";
      case "failed":
        return "failed";
      default:
        return "failed";
    }
  }
}
