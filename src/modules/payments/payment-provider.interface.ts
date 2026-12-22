/**
 * Payment provider abstraction.
 *
 * Mirrors design.md § "Payment Provider Abstraction" (Labi backend Phase 1).
 * Validating: Requirement 28.1 — a single `PaymentProvider` interface with
 * `initiate`, `verify`, `refund`, and `parseWebhook`, implemented by the
 * Paystack, Flutterwave, and Stripe adapters (tasks 22.2–22.4) and consumed
 * through the provider registry (task 22.5).
 *
 * Monetary conventions (see `src/shared/utils/money.ts`): every amount is a
 * non-negative integer in minor currency units (e.g. 100000 = ₦1,000.00).
 * Never floats, never major-unit decimals.
 *
 * The interface is transport-agnostic: providers wrap their own HTTP SDK
 * calls internally. `parseWebhook` receives the raw request body and the
 * provider-specific signature header value so each adapter can perform its
 * own HMAC verification before any payment state changes.
 */

/** Supported payment gateway identifiers. */
export type PaymentProviderName = "paystack" | "flutterwave" | "stripe";

/**
 * Parameters for starting a payment with a gateway.
 *
 * @property amountMinorUnits - integer minor units (e.g. kobo, cents); never a float
 */
export interface InitiateParams {
  orderId: string;
  amountMinorUnits: number;
  currency: string;
  customerEmail: string;
  returnUrl: string;
  metadata: Record<string, string>;
}

/**
 * Result of a successful payment initiation.
 * Redirect gateways (Paystack, Flutterwave) return `paymentUrl`;
 * Stripe Elements returns `clientSecret`. Exactly one is populated.
 */
export interface InitiateResult {
  reference: string;
  paymentUrl?: string;
  clientSecret?: string;
}

/**
 * Read-only verification result returned by `verify()`.
 * Callers must not mutate Payment documents based on this alone outside the
 * standard webhook/reconcile pipelines (Requirement 31.1/32.x).
 */
export interface VerifyResult {
  reference: string;
  status: "succeeded" | "failed" | "pending";
  amountMinorUnits: number;
  currency: string;
  paidAt?: Date;
}

/**
 * Normalised webhook event emitted after successful signature verification.
 */
export interface WebhookEvent {
  event: string;
  reference: string;
  status: "succeeded" | "failed" | "disputed";
  amountMinorUnits: number;
  currency: string;
  metadata: Record<string, unknown>;
}

/**
 * Result of a refund request issued against an existing payment reference.
 */
export interface RefundResult {
  refundReference: string;
  status: "succeeded" | "pending";
  amountMinorUnits: number;
}

/**
 * Thrown by `parseWebhook` when the payload signature does not verify.
 * Ingestion endpoints must translate this into an immediate HTTP 400 and
 * MUST NOT enqueue any job (design.md § Webhook Endpoints; Property 31).
 */
export class WebhookVerificationError extends Error {
  readonly code = "WEBHOOK_SIGNATURE_INVALID";

  constructor(message = "webhook signature verification failed") {
    super(message);
    this.name = "WebhookVerificationError";
  }
}

/**
 * Contract every payment gateway adapter must satisfy.
 * Validating: Requirement 28.1.
 */
export interface PaymentProvider {
  readonly name: PaymentProviderName;

  /**
   * Start a payment with the gateway and return the gateway reference plus
   * the redirect URL (Paystack/Flutterwave) or client secret (Stripe).
   * Validating: Requirement 28.2 (adapter side).
   */
  initiate(params: InitiateParams): Promise<InitiateResult>;

  /**
   * Read-only status check for an existing gateway reference.
   * Validating: Requirement 31.1 — verification only; no Payment mutation.
   */
  verify(reference: string): Promise<VerifyResult>;

  /**
   * Issue a (possibly partial) refund against an existing payment reference.
   * Validating: Requirement 33.2.
   */
  refund(
    reference: string,
    amountMinorUnits: number,
    reason?: string,
  ): Promise<RefundResult>;

  /**
   * Verify the raw webhook payload signature and return the normalised event.
   * Implementations MUST throw {@link WebhookVerificationError} on any
   * signature mismatch; they never enqueue jobs or mutate state themselves.
   * Validating: Requirement 30.1 (adapter side).
   */
  parseWebhook(payload: Buffer, signature: string): Promise<WebhookEvent>;
}
