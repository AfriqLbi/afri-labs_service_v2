import {
  BadRequestException,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  InternalServerErrorException,
  Post,
  Req,
} from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import { Request } from "express";
import { Queue } from "bullmq";

import {
  PaymentProviderName,
  WebhookEvent,
  WebhookVerificationError,
} from "./payment-provider.interface";
import {
  PAYMENT_PROVIDER_REGISTRY,
  PaymentProviderRegistry,
} from "./payment-provider.registry";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { ErrorCode } from "../../shared/types/error-codes";
import { Public } from "../../shared/decorators/public.decorator";

/**
 * BullMQ job name for webhook processing on the `payments` queue.
 * Task 23.4's ProcessWebhookProcessor registers under this same name.
 */
export const PROCESS_WEBHOOK_JOB_NAME = "process-webhook";

/** Express request carrying the raw (unparsed) body Buffer, when enabled. */
type RawBodyRequest = Request & { rawBody?: Buffer };

/** Per-provider webhook signature header names (lowercase, as Express exposes them). */
const SIGNATURE_HEADERS: Record<PaymentProviderName, string> = {
  paystack: "x-paystack-signature",
  flutterwave: "verif-hash",
  stripe: "stripe-signature",
};

/** Extract a (possibly repeated) header value as a single string. */
function readHeader(headers: Record<string, unknown>, name: string): string {
  const value = headers[name];
  if (Array.isArray(value)) return value.length > 0 ? String(value[0]) : "";
  return value === undefined || value === null ? "" : String(value);
}

/**
 * PaymentsWebhookController — gateway webhook ingestion (Task 23.3).
 *
 * Routes (all @Public, raw-body based; global prefix adds /api/v1):
 *   POST /payments/webhooks/paystack      — signature header x-paystack-signature
 *   POST /payments/webhooks/flutterwave   — signature header verif-hash
 *   POST /payments/webhooks/stripe        — signature header stripe-signature
 *
 * Flow per endpoint (Requirements 30.1–30.3):
 *   1. Read the raw request body Buffer (req.rawBody when Nest's rawBody
 *      capture is enabled; falls back to re-serialising the parsed body so
 *      tests and non-raw deployments still verify a deterministic payload).
 *   2. Call the provider's parseWebhook(payload, signature). A signature
 *      mismatch throws WebhookVerificationError → translated here into an
 *      immediate HTTP 400 (WEBHOOK_SIGNATURE_INVALID) with NO job enqueued,
 *      so no payment state can change from an unverifiable payload (Property 31).
 *   3. On success, enqueue a ProcessWebhookJob on the `payments` BullMQ queue
 *      with jobId `{reference}:{eventType}` — BullMQ deduplicates concurrent
 *      deliveries of the same event under that id. The enqueue is
 *      fire-and-forget: a Redis blip must not fail the gateway's webhook
 *      call (the reconcile processor is the safety net).
 *   4. Return HTTP 200 { received: true } so the gateway stops retrying.
 */
@Public()
@Controller("payments/webhooks")
export class PaymentsWebhookController {
  constructor(
    @Inject(PAYMENT_PROVIDER_REGISTRY)
    private readonly registry: PaymentProviderRegistry,
    @InjectQueue(QUEUE_NAMES.PAYMENTS)
    private readonly paymentsQueue: Queue,
  ) {}

  @Post("paystack")
  @HttpCode(HttpStatus.OK)
  async handlePaystackWebhook(
    @Req() req: RawBodyRequest,
  ): Promise<{ received: boolean }> {
    return this.ingest(req, "paystack");
  }

  @Post("flutterwave")
  @HttpCode(HttpStatus.OK)
  async handleFlutterwaveWebhook(
    @Req() req: RawBodyRequest,
  ): Promise<{ received: boolean }> {
    return this.ingest(req, "flutterwave");
  }

  @Post("stripe")
  @HttpCode(HttpStatus.OK)
  async handleStripeWebhook(
    @Req() req: RawBodyRequest,
  ): Promise<{ received: boolean }> {
    return this.ingest(req, "stripe");
  }

  /**
   * Shared ingestion path: verify signature, then enqueue the process-webhook
   * job keyed `{reference}:{eventType}`.
   */
  private async ingest(
    req: RawBodyRequest,
    providerName: PaymentProviderName,
  ): Promise<{ received: boolean }> {
    const provider = this.registry.get(providerName);
    if (!provider) {
      // Registry keys are fixed at module composition; kept defensive only.
      throw new InternalServerErrorException({
        code: ErrorCode.INTERNAL_ERROR,
        message: `No payment provider registered under "${providerName}"`,
      });
    }

    const payload = this.readRawBody(req);
    const signature = readHeader(
      req.headers as Record<string, unknown>,
      SIGNATURE_HEADERS[providerName],
    );

    let event: WebhookEvent;
    try {
      event = await provider.parseWebhook(payload, signature);
    } catch (err) {
      if (err instanceof WebhookVerificationError) {
        // Fail fast: HTTP 400, nothing enqueued (Requirements 30.2, 30.3).
        throw new BadRequestException({
          code: ErrorCode.WEBHOOK_SIGNATURE_INVALID,
          message: `${providerName} webhook signature verification failed`,
        });
      }
      throw err;
    }

    // Fire-and-forget enqueue guarded the same way as the OrdersService
    // notification enqueue: a Redis blip must not fail the webhook response.
    await this.paymentsQueue
      .add(
        PROCESS_WEBHOOK_JOB_NAME,
        {
          provider: provider.name,
          eventType: event.event,
          reference: event.reference,
          status: event.status,
          amountMinorUnits: event.amountMinorUnits,
          currency: event.currency,
          event,
        },
        {
          jobId: `${event.reference}:${event.event}`,
          removeOnComplete: true,
        },
      )
      .catch(() => {
        // Enqueue failures are intentionally swallowed; the reconcile
        // processor (Task 23.6) re-verifies stale pending payments.
      });

    return { received: true };
  }

  /** Raw body when captured; otherwise re-serialise the parsed body. */
  private readRawBody(req: RawBodyRequest): Buffer {
    if (req.rawBody) return req.rawBody;
    return Buffer.from(JSON.stringify(req.body ?? {}));
  }
}
