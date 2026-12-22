import * as crypto from 'crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import {
  InitiateParams,
  InitiateResult,
  PaymentProvider,
  PaymentProviderName,
  RefundResult,
  VerifyResult,
  WebhookEvent,
  WebhookVerificationError,
} from '../payment-provider.interface';

/**
 * Minimal HTTP client type — matches axios and allows injection of test stubs.
 * Stripe mutation endpoints require `application/x-www-form-urlencoded` bodies,
 * so the body string is already URL-encoded before being handed to this client.
 */
export type HttpClient = (
  url: string,
  options: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{ data: unknown }>;

/** Default production HTTP client backed by axios. */
const defaultHttpClient: HttpClient = async (url, { method, headers, body }) => {
  const response = await axios.request<unknown>({
    url,
    method: method as 'GET' | 'POST',
    headers,
    // Stripe expects a pre-encoded string body for form-encoded requests.
    data: body ?? undefined,
  });
  return { data: response.data };
};

/**
 * Stripe adapter — implements {@link PaymentProvider}.
 *
 * Monetary amounts follow the project convention: non-negative integers in
 * minor currency units (cents, kobo, etc.). Stripe natively uses minor units
 * so no conversion is required.
 *
 * Config keys consumed:
 *   stripe.secretKey      — env STRIPE_SECRET_KEY
 *   stripe.webhookSecret  — env STRIPE_WEBHOOK_SECRET
 *
 * Webhook verification uses Stripe's signed-header scheme:
 *   header: `t=<timestamp>,v1=<hmac_hex>`
 *   signed payload: `<timestamp>.<raw_body>`
 *   algorithm: HMAC-SHA256 keyed on `STRIPE_WEBHOOK_SECRET`
 *
 * Validates: Requirement 28.2
 */
@Injectable()
export class StripeProvider implements PaymentProvider {
  readonly name: PaymentProviderName = 'stripe';

  private readonly secretKey: string;
  private readonly webhookSecret: string;
  private readonly http: HttpClient;

  constructor(
    private readonly config: ConfigService,
    http?: HttpClient,
  ) {
    this.secretKey = this.config.get<string>('stripe.secretKey') ?? '';
    this.webhookSecret = this.config.get<string>('stripe.webhookSecret') ?? '';
    this.http = http ?? defaultHttpClient;
  }

  // ─── initiate ─────────────────────────────────────────────────────────────

  async initiate(params: InitiateParams): Promise<InitiateResult> {
    const formBody = new URLSearchParams({
      amount: String(params.amountMinorUnits),
      currency: params.currency,
      'metadata[orderId]': params.orderId,
      'metadata[storeId]': params.metadata['storeId'] ?? '',
    }).toString();

    const response = await this.http(
      'https://api.stripe.com/v1/payment_intents',
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.secretKey}:`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: formBody,
      },
    );

    const pi = response.data as { id: string; client_secret: string };

    return {
      reference: pi.id,
      clientSecret: pi.client_secret,
    };
  }

  // ─── verify ───────────────────────────────────────────────────────────────

  async verify(reference: string): Promise<VerifyResult> {
    const response = await this.http(
      `https://api.stripe.com/v1/payment_intents/${encodeURIComponent(reference)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.secretKey}:`).toString('base64')}`,
        },
      },
    );

    const pi = response.data as {
      id: string;
      status: string;
      amount: number;
      currency: string;
      created: number;
    };

    return {
      reference: pi.id,
      status: this.mapStatus(pi.status),
      amountMinorUnits: pi.amount,
      currency: pi.currency,
      // Stripe stores `created` as a Unix timestamp (seconds).
      paidAt:
        pi.status === 'succeeded' && pi.created
          ? new Date(pi.created * 1000)
          : undefined,
    };
  }

  // ─── refund ───────────────────────────────────────────────────────────────

  async refund(reference: string, amountMinorUnits: number): Promise<RefundResult> {
    const formBody = new URLSearchParams({
      payment_intent: reference,
      amount: String(amountMinorUnits),
    }).toString();

    const response = await this.http('https://api.stripe.com/v1/refunds', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.secretKey}:`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formBody,
    });

    const refund = response.data as { id: string; status: string };

    return {
      refundReference: refund.id,
      status: refund.status === 'succeeded' ? 'succeeded' : 'pending',
      amountMinorUnits,
    };
  }

  // ─── parseWebhook ─────────────────────────────────────────────────────────

  async parseWebhook(payload: Buffer, signature: string): Promise<WebhookEvent> {
    // Parse `t=<timestamp>,v1=<hmac_hex>` header.
    let timestamp: string | undefined;
    let v1Signature: string | undefined;

    try {
      for (const part of signature.split(',')) {
        const eqIdx = part.indexOf('=');
        if (eqIdx === -1) continue;
        const key = part.slice(0, eqIdx).trim();
        const val = part.slice(eqIdx + 1).trim();
        if (key === 't') timestamp = val;
        if (key === 'v1') v1Signature = val;
      }
    } catch {
      throw new WebhookVerificationError();
    }

    if (!timestamp || !v1Signature) {
      throw new WebhookVerificationError();
    }

    // Stripe signed payload format: `<timestamp>.<raw_body>`
    const signedPayload = `${timestamp}.${payload.toString('utf8')}`;
    const expected = crypto
      .createHmac('sha256', this.webhookSecret)
      .update(signedPayload)
      .digest('hex');

    let signaturesMatch = false;
    try {
      signaturesMatch = crypto.timingSafeEqual(
        Buffer.from(expected, 'hex'),
        Buffer.from(v1Signature, 'hex'),
      );
    } catch {
      // Buffers have different lengths — definite mismatch.
      signaturesMatch = false;
    }

    if (!signaturesMatch) {
      throw new WebhookVerificationError();
    }

    const event = JSON.parse(payload.toString('utf8')) as {
      type: string;
      data: {
        object: {
          id: string;
          status: string;
          amount: number;
          currency: string;
          metadata?: Record<string, unknown>;
        };
      };
    };

    return {
      event: event.type,
      reference: event.data.object.id,
      status: this.mapWebhookStatus(event.data.object.status),
      amountMinorUnits: event.data.object.amount,
      currency: event.data.object.currency,
      metadata: event.data.object.metadata ?? {},
    };
  }

  // ─── helpers ──────────────────────────────────────────────────────────────

  private mapStatus(stripeStatus: string): 'succeeded' | 'failed' | 'pending' {
    switch (stripeStatus) {
      case 'succeeded':
        return 'succeeded';
      case 'canceled':
      case 'payment_failed':
        return 'failed';
      default:
        return 'pending';
    }
  }

  private mapWebhookStatus(
    stripeStatus: string,
  ): 'succeeded' | 'failed' | 'disputed' {
    switch (stripeStatus) {
      case 'succeeded':
        return 'succeeded';
      case 'canceled':
      case 'payment_failed':
        return 'failed';
      default:
        return 'failed';
    }
  }
}
