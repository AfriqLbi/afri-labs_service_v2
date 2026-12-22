import "reflect-metadata";
import { BadRequestException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { getQueueToken } from "@nestjs/bullmq";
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
  WebhookEvent,
  WebhookVerificationError,
} from "./payment-provider.interface";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

type RawRequest = {
  rawBody?: Buffer;
  body?: unknown;
  headers: Record<string, unknown>;
};

/** Build a stub provider whose parseWebhook validates the signature. */
function makeProvider(name: string): PaymentProvider & {
  parseWebhook: jest.Mock;
} {
  return {
    name: name as PaymentProvider["name"],
    initiate: jest.fn(),
    verify: jest.fn(),
    refund: jest.fn(),
    parseWebhook: jest.fn(
      async (payload: Buffer, signature: string): Promise<WebhookEvent> => {
        if (signature !== "valid-signature") {
          throw new WebhookVerificationError();
        }
        const parsed = JSON.parse(payload.toString("utf8")) as {
          event: string;
          data: Record<string, unknown>;
        };
        return {
          event: parsed.event,
          reference: String(parsed.data["reference"]),
          status: "succeeded",
          amountMinorUnits: Number(parsed.data["amountMinorUnits"]),
          currency: String(parsed.data["currency"]),
          metadata: {},
        };
      },
    ),
  };
}

describe("PaymentsWebhookController (Task 23.3)", () => {
  let controller: PaymentsWebhookController;
  let queue: { add: jest.Mock };
  let paystack: ReturnType<typeof makeProvider>;
  let flutterwave: ReturnType<typeof makeProvider>;
  let stripe: ReturnType<typeof makeProvider>;
  let registry: PaymentProviderRegistry;

  const payload = (reference: string) => ({
    event: "charge.success",
    data: { reference, amountMinorUnits: 150000, currency: "NGN" },
  });

  beforeEach(async () => {
    paystack = makeProvider("paystack");
    flutterwave = makeProvider("flutterwave");
    stripe = makeProvider("stripe");
    registry = new Map<string, PaymentProvider>([
      ["paystack", paystack],
      ["flutterwave", flutterwave],
      ["stripe", stripe],
    ]);
    queue = { add: jest.fn().mockResolvedValue({ id: "job-1" }) };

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

    controller = moduleRef.get(PaymentsWebhookController);
    queue.add.mockClear();
  });

  const cases = [
    {
      provider: "paystack" as const,
      headerName: "x-paystack-signature",
      invoke: (req: RawRequest) =>
        controller.handlePaystackWebhook(req as never),
    },
    {
      provider: "flutterwave" as const,
      headerName: "verif-hash",
      invoke: (req: RawRequest) =>
        controller.handleFlutterwaveWebhook(req as never),
    },
    {
      provider: "stripe" as const,
      headerName: "stripe-signature",
      invoke: (req: RawRequest) => controller.handleStripeWebhook(req as never),
    },
  ];

  describe.each(cases)(
    "$provider webhook ingestion",
    ({ provider, headerName, invoke }) => {
      it("enqueues one process-webhook job keyed reference:event and returns received:true", async () => {
        const body = payload(`ref-${provider}`);
        const req: RawRequest = {
          rawBody: Buffer.from(JSON.stringify(body)),
          body,
          headers: { [headerName]: "valid-signature" },
        };

        const result = await invoke(req);

        expect(result).toEqual({ received: true });
        expect(queue.add).toHaveBeenCalledTimes(1);

        const [jobName, data, options] = queue.add.mock.calls[0] as [
          string,
          Record<string, unknown>,
          Record<string, unknown>,
        ];
        expect(jobName).toBe(PROCESS_WEBHOOK_JOB_NAME);
        expect(options["jobId"]).toBe(`ref-${provider}:charge.success`);
        expect(options["removeOnComplete"]).toBe(true);
        expect(data["provider"]).toBe(provider);
        expect(data["reference"]).toBe(`ref-${provider}`);
        expect(data["eventType"]).toBe("charge.success");
        expect(data["status"]).toBe("succeeded");
        expect(data["amountMinorUnits"]).toBe(150000);
        expect(data["currency"]).toBe("NGN");
      });

      it("passes the raw body buffer and signature header to parseWebhook", async () => {
        const body = payload(`ref-${provider}-2`);
        const raw = Buffer.from(JSON.stringify(body));
        const req: RawRequest = {
          rawBody: raw,
          body,
          headers: { [headerName]: "valid-signature" },
        };

        await invoke(req);

        expect(paystack.parseWebhook).toHaveBeenCalledTimes(
          provider === "paystack" ? 1 : 0,
        );
        expect(flutterwave.parseWebhook).toHaveBeenCalledTimes(
          provider === "flutterwave" ? 1 : 0,
        );
        expect(stripe.parseWebhook).toHaveBeenCalledTimes(
          provider === "stripe" ? 1 : 0,
        );

        const stub =
          provider === "paystack"
            ? paystack
            : provider === "flutterwave"
              ? flutterwave
              : stripe;
        const [payloadArg, signatureArg] = stub.parseWebhook.mock.calls[0] as [
          Buffer,
          string,
        ];
        expect(payloadArg).toBe(raw);
        expect(signatureArg).toBe("valid-signature");
      });

      it("maps signature verification failure to a 400 coded BadRequestException with zero enqueues", async () => {
        const body = payload(`ref-${provider}-bad`);
        const req: RawRequest = {
          rawBody: Buffer.from(JSON.stringify(body)),
          body,
          headers: { [headerName]: "tampered-signature" },
        };

        await expect(invoke(req)).rejects.toBeInstanceOf(BadRequestException);

        try {
          await invoke(req);
          fail("expected rejection");
        } catch (err) {
          const bad = err as BadRequestException;
          expect(bad.getStatus()).toBe(400);
          const response = bad.getResponse() as {
            code: string;
            message: string;
          };
          expect(response["code"]).toBe("WEBHOOK_SIGNATURE_INVALID");
          expect(typeof response["message"]).toBe("string");
        }

        expect(queue.add).not.toHaveBeenCalled();
      });

      it("rejects a missing signature header the same way (400, no enqueue)", async () => {
        const body = payload(`ref-${provider}-nosig`);
        const req: RawRequest = {
          rawBody: Buffer.from(JSON.stringify(body)),
          body,
          headers: {},
        };

        await expect(invoke(req)).rejects.toBeInstanceOf(BadRequestException);
        expect(queue.add).not.toHaveBeenCalled();
      });

      it("still returns received:true when the queue enqueue rejects", async () => {
        const body = payload(`ref-${provider}-redisdown`);
        const req: RawRequest = {
          rawBody: Buffer.from(JSON.stringify(body)),
          body,
          headers: { [headerName]: "valid-signature" },
        };
        queue.add.mockRejectedValue(new Error("ECONNREFUSED redis"));

        await expect(invoke(req)).resolves.toEqual({ received: true });
      });

      it("falls back to re-serialising req.body when rawBody is absent", async () => {
        const body = payload(`ref-${provider}-fallback`);
        const req: RawRequest = {
          body,
          headers: { [headerName]: "valid-signature" },
        };

        const result = await invoke(req);
        expect(result).toEqual({ received: true });
        expect(queue.add).toHaveBeenCalledTimes(1);

        const stub =
          provider === "paystack"
            ? paystack
            : provider === "flutterwave"
              ? flutterwave
              : stripe;
        const [payloadArg] = stub.parseWebhook.mock.calls[0] as [Buffer];
        expect(JSON.parse(payloadArg.toString("utf8"))).toEqual(body);
      });

      it("handles repeated header values (string[]) by using the first value", async () => {
        const body = payload(`ref-${provider}-dup`);
        const req: RawRequest = {
          rawBody: Buffer.from(JSON.stringify(body)),
          body,
          headers: { [headerName]: ["valid-signature", "other"] },
        };

        await expect(invoke(req)).resolves.toEqual({ received: true });
      });
    },
  );
});
