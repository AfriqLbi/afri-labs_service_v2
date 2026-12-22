/**
 * Property Tests — Webhook Signature Verification Gatekeeps Job Enqueueing
 *
 * Property 31: Webhook Signature Verification Gatekeeps Job Enqueueing
 *
 * For any incoming webhook payload where PaymentProvider.parseWebhook()
 * throws (signature mismatch), the system SHALL return HTTP 400 and SHALL
 * NOT enqueue any BullMQ job, ensuring no payment state changes result from
 * the request.
 *
 * **Validates: Requirements 30.2**
 */

import "reflect-metadata";
import { BadRequestException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { getQueueToken } from "@nestjs/bullmq";
import fc from "fast-check";

import {
  PaymentsWebhookController,
  PROCESS_WEBHOOK_JOB_NAME,
} from "./payments-webhook.controller";
import {
  PAYMENT_PROVIDER_REGISTRY,
  PaymentProviderRegistry,
} from "./payment-provider.registry";
import {
  PaymentProvider,
  PaymentProviderName,
  WebhookEvent,
  WebhookVerificationError,
} from "./payment-provider.interface";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { ErrorCode } from "../../shared/types/error-codes";

// ─── Arbitrary generators ───────────────────────────────────────────────────

/**
 * Generates printable ASCII strings of varying length — suitable for
 * constructing webhook payloads, signatures, and gateway references that
 * span the realistic input space without hitting serialisation edge cases.
 */
const asciiStringArb = fc.string({ minLength: 0, maxLength: 500 });

/** Non-empty strings — event names, gateway references, etc. */
const nonEmptyAsciiArb = fc.string({ minLength: 1, maxLength: 200 });

/** Arbitrary byte buffers representing raw request payloads. */
const payloadBufArb = fc
  .array(fc.integer({ min: 0, max: 255 }), { minLength: 0, maxLength: 2000 })
  .map((bytes) => Buffer.from(bytes));

/** Arbitrary signature header value — anything a caller might provide. */
const signatureArb = asciiStringArb;

/** All three supported provider names. */
const providerNameArb = fc.constantFrom<PaymentProviderName>(
  "paystack",
  "flutterwave",
  "stripe",
);

// ─── Minimal stub factories ──────────────────────────────────────────────────

/** Returns a provider stub whose parseWebhook ALWAYS throws WebhookVerificationError. */
function makeRejectingProvider(name: PaymentProviderName): PaymentProvider {
  return {
    name,
    initiate: jest.fn(),
    verify: jest.fn(),
    refund: jest.fn(),
    parseWebhook: jest.fn().mockRejectedValue(new WebhookVerificationError()),
  };
}

/**
 * Returns a provider stub whose parseWebhook ALWAYS resolves with a
 * normalised WebhookEvent using the provided reference and eventName.
 */
function makeAcceptingProvider(
  name: PaymentProviderName,
  reference: string,
  eventName: string,
): PaymentProvider {
  const event: WebhookEvent = {
    event: eventName,
    reference,
    status: "succeeded",
    amountMinorUnits: 150000,
    currency: "NGN",
    metadata: {},
  };
  return {
    name,
    initiate: jest.fn(),
    verify: jest.fn(),
    refund: jest.fn(),
    parseWebhook: jest.fn().mockResolvedValue(event),
  };
}

/** Signature header name used by each provider. */
const SIGNATURE_HEADERS: Record<PaymentProviderName, string> = {
  paystack: "x-paystack-signature",
  flutterwave: "verif-hash",
  stripe: "stripe-signature",
};

/** Build the controller + queue mock pair for the given registry. */
async function buildController(registry: PaymentProviderRegistry): Promise<{
  controller: PaymentsWebhookController;
  queue: { add: jest.Mock };
}> {
  const queue = { add: jest.fn().mockResolvedValue({ id: "job-1" }) };

  const moduleRef = await Test.createTestingModule({
    controllers: [PaymentsWebhookController],
    providers: [
      { provide: PAYMENT_PROVIDER_REGISTRY, useValue: registry },
      {
        provide: getQueueToken(QUEUE_NAMES.PAYMENTS),
        useValue: queue,
      },
    ],
  }).compile();

  return {
    controller: moduleRef.get(PaymentsWebhookController),
    queue,
  };
}

/**
 * Dispatch the HTTP handler for `providerName` on `controller` with the
 * given raw payload and signature header value.
 */
async function invokeWebhook(
  controller: PaymentsWebhookController,
  providerName: PaymentProviderName,
  rawBody: Buffer,
  signature: string,
): Promise<{ received: boolean }> {
  const req = {
    rawBody,
    body: {},
    headers: { [SIGNATURE_HEADERS[providerName]]: signature },
  };
  switch (providerName) {
    case "paystack":
      return controller.handlePaystackWebhook(req as never);
    case "flutterwave":
      return controller.handleFlutterwaveWebhook(req as never);
    case "stripe":
      return controller.handleStripeWebhook(req as never);
  }
}

// ─── Property tests ─────────────────────────────────────────────────────────

/**
 * Property 31: Webhook Signature Verification Gatekeeps Job Enqueueing
 *
 * For ANY (provider, payload, signature) combination where the provider's
 * parseWebhook throws WebhookVerificationError (the canonical signature-
 * mismatch path), the controller MUST:
 *   (a) throw BadRequestException with status 400
 *   (b) include WEBHOOK_SIGNATURE_INVALID in the response code
 *   (c) NOT enqueue a single BullMQ job on the payments queue
 *
 * This invariant must hold regardless of the payload content, the signature
 * value, and which of the three providers is handling the request.
 *
 * **Validates: Requirements 30.2**
 */
describe(
  "Property 31: Webhook Signature Verification Gatekeeps Job Enqueueing (Task 23.7)",
  () => {
    it(
      "never enqueues a job and returns 400 for any failed signature verification",
      async () => {
        await fc.assert(
          fc.asyncProperty(
            providerNameArb,
            payloadBufArb,
            signatureArb,
            async (providerName, payload, signature) => {
              const rejectingProvider = makeRejectingProvider(providerName);
              const registry = new Map<string, PaymentProvider>([
                [providerName, rejectingProvider],
              ]);
              const { controller, queue } = await buildController(registry);

              let caughtError: unknown = null;
              try {
                await invokeWebhook(controller, providerName, payload, signature);
              } catch (err) {
                caughtError = err;
              }

              // (a) + (b) the exception must be a 400 BadRequest with the
              // canonical WEBHOOK_SIGNATURE_INVALID code.
              if (!(caughtError instanceof BadRequestException)) {
                return false;
              }
              const response = caughtError.getResponse() as {
                code?: string;
                message?: string;
              };
              if (response.code !== ErrorCode.WEBHOOK_SIGNATURE_INVALID) {
                return false;
              }

              // (c) no job must have been enqueued on the payments queue.
              if (queue.add.mock.calls.length !== 0) {
                return false;
              }

              return true;
            },
          ),
          { numRuns: 200, verbose: false },
        );
      },
    );

    it(
      "signature failure applies equally across all three providers for identical payloads",
      async () => {
        await fc.assert(
          fc.asyncProperty(
            payloadBufArb,
            signatureArb,
            async (payload, signature) => {
              // All three providers configured to reject the signature.
              const registry = new Map<string, PaymentProvider>([
                ["paystack", makeRejectingProvider("paystack")],
                ["flutterwave", makeRejectingProvider("flutterwave")],
                ["stripe", makeRejectingProvider("stripe")],
              ]);
              const { controller, queue } = await buildController(registry);

              const results = await Promise.allSettled([
                invokeWebhook(controller, "paystack", payload, signature),
                invokeWebhook(controller, "flutterwave", payload, signature),
                invokeWebhook(controller, "stripe", payload, signature),
              ]);

              // Every provider invocation must have been rejected.
              const allRejected = results.every(
                (r) => r.status === "rejected",
              );
              if (!allRejected) return false;

              // Every rejection must be a 400 BadRequestException.
              const allBadRequest = results.every((r) => {
                if (r.status !== "rejected") return false;
                return r.reason instanceof BadRequestException;
              });
              if (!allBadRequest) return false;

              // No job should have been enqueued across all three attempts.
              if (queue.add.mock.calls.length !== 0) return false;

              return true;
            },
          ),
          { numRuns: 100, verbose: false },
        );
      },
    );

    it(
      "valid signature always leads to exactly one job enqueue and returns received:true",
      async () => {
        await fc.assert(
          fc.asyncProperty(
            providerNameArb,
            nonEmptyAsciiArb,
            nonEmptyAsciiArb,
            async (providerName, reference, eventName) => {
              const acceptingProvider = makeAcceptingProvider(
                providerName,
                reference,
                eventName,
              );
              const registry = new Map<string, PaymentProvider>([
                [providerName, acceptingProvider],
              ]);
              const { controller, queue } = await buildController(registry);

              // Payload content is irrelevant here — the stub always resolves.
              const payload = Buffer.from(
                JSON.stringify({ reference, event: eventName }),
              );

              let result: { received: boolean } | null = null;
              try {
                result = await invokeWebhook(
                  controller,
                  providerName,
                  payload,
                  "any-sig", // stub ignores the actual signature value
                );
              } catch {
                // If an unexpected error fires, the property fails.
                return false;
              }

              // The controller must return { received: true }.
              if (!result || result.received !== true) return false;

              // Exactly one job must have been added to the queue.
              // (Duplicate events across separate runs share the same jobId
              // key; BullMQ deduplicates at the broker — the add call still
              // fires once per controller invocation.)
              if (queue.add.mock.calls.length !== 1) return false;

              const [jobName, , opts] = queue.add.mock.calls[0] as [
                string,
                unknown,
                Record<string, unknown>,
              ];
              if (jobName !== PROCESS_WEBHOOK_JOB_NAME) return false;

              // Job key: {reference}:{eventName}
              const expectedJobId = `${reference}:${eventName}`;
              if ((opts as Record<string, unknown>)["jobId"] !== expectedJobId) {
                return false;
              }

              return true;
            },
          ),
          { numRuns: 200, verbose: false },
        );
      },
    );

    it(
      "queue enqueue failure (Redis down) never causes a 400 — it is fire-and-forget",
      async () => {
        await fc.assert(
          fc.asyncProperty(
            providerNameArb,
            nonEmptyAsciiArb,
            nonEmptyAsciiArb,
            async (providerName, reference, eventName) => {
              const acceptingProvider = makeAcceptingProvider(
                providerName,
                reference,
                eventName,
              );
              const registry = new Map<string, PaymentProvider>([
                [providerName, acceptingProvider],
              ]);

              // Queue that always rejects — simulates a Redis outage.
              const failingQueue = {
                add: jest
                  .fn()
                  .mockRejectedValue(new Error("ECONNREFUSED redis")),
              };

              const moduleRef = await Test.createTestingModule({
                controllers: [PaymentsWebhookController],
                providers: [
                  { provide: PAYMENT_PROVIDER_REGISTRY, useValue: registry },
                  {
                    provide: getQueueToken(QUEUE_NAMES.PAYMENTS),
                    useValue: failingQueue,
                  },
                ],
              }).compile();

              const controller = moduleRef.get(PaymentsWebhookController);

              const payload = Buffer.from(
                JSON.stringify({ reference, event: eventName }),
              );

              let result: { received: boolean } | null = null;
              try {
                result = await invokeWebhook(
                  controller,
                  providerName,
                  payload,
                  "any-sig",
                );
              } catch {
                // A throw here means the queue failure bubbled out — that is
                // the bug the property is guarding against.
                return false;
              }

              // Despite the Redis failure the response must still be
              // { received: true } — the reconcile processor is the safety net.
              return result?.received === true;
            },
          ),
          { numRuns: 100, verbose: false },
        );
      },
    );

    it(
      "WEBHOOK_SIGNATURE_INVALID code is present on every 400 from signature failure",
      async () => {
        await fc.assert(
          fc.asyncProperty(
            providerNameArb,
            payloadBufArb,
            signatureArb,
            async (providerName, payload, signature) => {
              const rejectingProvider = makeRejectingProvider(providerName);
              const registry = new Map<string, PaymentProvider>([
                [providerName, rejectingProvider],
              ]);
              const { controller } = await buildController(registry);

              let thrownErr: unknown = null;
              try {
                await invokeWebhook(controller, providerName, payload, signature);
              } catch (err) {
                thrownErr = err;
              }

              if (!(thrownErr instanceof BadRequestException)) return false;

              const body = thrownErr.getResponse() as Record<string, unknown>;
              return body["code"] === ErrorCode.WEBHOOK_SIGNATURE_INVALID;
            },
          ),
          { numRuns: 200, verbose: false },
        );
      },
    );
  },
);
