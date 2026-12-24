import * as crypto from "crypto";
import { ConfigService } from "@nestjs/config";
import { PaystackProvider, HttpClient } from "./paystack.provider";
import {
  InitiateParams,
  WebhookVerificationError,
} from "../payment-provider.interface";

// ─── helpers ────────────────────────────────────────────────────────────────

function makeConfig(overrides: Record<string, string> = {}): ConfigService {
  const values: Record<string, string> = {
    "paystack.secretKey": "sk_test_secret",
    "paystack.webhookSecret": "wh_secret_key",
    ...overrides,
  };
  return {
    get: <T>(key: string): T => values[key] as unknown as T,
  } as unknown as ConfigService;
}

function makeHttp(response: unknown): HttpClient {
  return jest.fn().mockResolvedValue({ data: response });
}

/** Construct a PaystackProvider and optionally override the http client. */
function makeProvider(
  http?: HttpClient,
  configOverrides?: Record<string, string>,
): PaystackProvider {
  const provider = new PaystackProvider(makeConfig(configOverrides));
  if (http) provider.http = http;
  return provider;
}

function signPayload(payload: Buffer, secret: string): string {
  return crypto.createHmac("sha512", secret).update(payload).digest("hex");
}

const BASE_INITIATE_PARAMS: InitiateParams = {
  orderId: "order-123",
  amountMinorUnits: 150000,
  currency: "NGN",
  customerEmail: "buyer@example.com",
  returnUrl: "https://frontend.example.com/callback",
  metadata: { storeId: "store-abc" },
};

// ─── initiate ───────────────────────────────────────────────────────────────

describe("PaystackProvider.initiate()", () => {
  it("calls the correct Paystack URL", async () => {
    const http = makeHttp({
      data: {
        reference: "PAY-REF-001",
        authorization_url: "https://paystack.com/pay/abc",
      },
    });
    const provider = makeProvider(http);

    await provider.initiate(BASE_INITIATE_PARAMS);

    expect(http).toHaveBeenCalledWith(
      "https://api.paystack.co/transaction/initialize",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("sends Bearer authorization header", async () => {
    const http = makeHttp({
      data: {
        reference: "PAY-REF-001",
        authorization_url: "https://paystack.com/pay/abc",
      },
    });
    const provider = makeProvider(http);

    await provider.initiate(BASE_INITIATE_PARAMS);

    const [, options] = (http as jest.Mock).mock.calls[0] as [
      string,
      { headers: Record<string, string> },
    ];
    expect(options.headers["Authorization"]).toBe("Bearer sk_test_secret");
  });

  it("sends the amount as minor units in the request body", async () => {
    const http = makeHttp({
      data: {
        reference: "PAY-REF-001",
        authorization_url: "https://paystack.com/pay/abc",
      },
    });
    const provider = makeProvider(http);

    await provider.initiate(BASE_INITIATE_PARAMS);

    const [, options] = (http as jest.Mock).mock.calls[0] as [
      string,
      { body: string },
    ];
    const body = JSON.parse(options.body!);
    expect(body.amount).toBe(150000);
    expect(body.email).toBe("buyer@example.com");
    expect(body.reference).toBe("order-123");
    expect(body.currency).toBe("NGN");
    expect(body.callback_url).toBe("https://frontend.example.com/callback");
    expect(body.metadata).toEqual({ storeId: "store-abc" });
  });

  it("returns reference and paymentUrl from Paystack response", async () => {
    const http = makeHttp({
      data: {
        reference: "PAY-REF-001",
        authorization_url: "https://paystack.com/pay/abc",
      },
    });
    const provider = makeProvider(http);

    const result = await provider.initiate(BASE_INITIATE_PARAMS);

    expect(result.reference).toBe("PAY-REF-001");
    expect(result.paymentUrl).toBe("https://paystack.com/pay/abc");
    expect(result.clientSecret).toBeUndefined();
  });
});

// ─── verify ─────────────────────────────────────────────────────────────────

describe("PaystackProvider.verify()", () => {
  function makeVerifyResponse(status: string, paidAt?: string) {
    return {
      data: {
        reference: "PAY-REF-001",
        status,
        amount: 150000,
        currency: "NGN",
        paid_at: paidAt,
      },
    };
  }

  it('maps "success" → "succeeded"', async () => {
    const provider = makeProvider(makeHttp(makeVerifyResponse("success", "2024-01-15T10:00:00.000Z")));
    const result = await provider.verify("PAY-REF-001");
    expect(result.status).toBe("succeeded");
    expect(result.paidAt).toEqual(new Date("2024-01-15T10:00:00.000Z"));
  });

  it('maps "failed" → "failed"', async () => {
    const provider = makeProvider(makeHttp(makeVerifyResponse("failed")));
    const result = await provider.verify("PAY-REF-001");
    expect(result.status).toBe("failed");
  });

  it('maps "abandoned" → "failed"', async () => {
    const provider = makeProvider(makeHttp(makeVerifyResponse("abandoned")));
    const result = await provider.verify("PAY-REF-001");
    expect(result.status).toBe("failed");
  });

  it('maps any other status → "pending"', async () => {
    const provider = makeProvider(makeHttp(makeVerifyResponse("ongoing")));
    const result = await provider.verify("PAY-REF-001");
    expect(result.status).toBe("pending");
  });

  it("returns the correct shape", async () => {
    const provider = makeProvider(makeHttp(makeVerifyResponse("success", "2024-01-15T10:00:00.000Z")));
    const result = await provider.verify("PAY-REF-001");
    expect(result.reference).toBe("PAY-REF-001");
    expect(result.amountMinorUnits).toBe(150000);
    expect(result.currency).toBe("NGN");
  });

  it("calls the correct URL with the reference encoded", async () => {
    const http = makeHttp(makeVerifyResponse("success"));
    const provider = makeProvider(http);
    await provider.verify("PAY-REF-001");

    const [url] = (http as jest.Mock).mock.calls[0] as [string];
    expect(url).toBe("https://api.paystack.co/transaction/verify/PAY-REF-001");
  });
});

// ─── refund ─────────────────────────────────────────────────────────────────

describe("PaystackProvider.refund()", () => {
  it("calls the correct Paystack refund URL", async () => {
    const http = makeHttp({
      data: { transaction: { reference: "PAY-REF-001" } },
    });
    const provider = makeProvider(http);

    await provider.refund("PAY-REF-001", 50000);

    const [url] = (http as jest.Mock).mock.calls[0] as [string];
    expect(url).toBe("https://api.paystack.co/refund");
  });

  it("sends correct body with transaction reference and amount", async () => {
    const http = makeHttp({
      data: { transaction: { reference: "PAY-REF-001" } },
    });
    const provider = makeProvider(http);

    await provider.refund("PAY-REF-001", 50000);

    const [, options] = (http as jest.Mock).mock.calls[0] as [
      string,
      { body: string },
    ];
    const body = JSON.parse(options.body!);
    expect(body.transaction).toBe("PAY-REF-001");
    expect(body.amount).toBe(50000);
  });

  it("returns refundReference, status=pending, and echoed amountMinorUnits", async () => {
    const http = makeHttp({
      data: { transaction: { reference: "PAY-REF-001" } },
    });
    const provider = makeProvider(http);

    const result = await provider.refund("PAY-REF-001", 50000);

    expect(result.refundReference).toBe("PAY-REF-001");
    expect(result.status).toBe("pending");
    expect(result.amountMinorUnits).toBe(50000);
  });
});

// ─── parseWebhook ───────────────────────────────────────────────────────────

describe("PaystackProvider.parseWebhook()", () => {
  const webhookSecret = "wh_secret_key";

  function buildPayload(
    override: Partial<{
      event: string;
      status: string;
      amount: number;
      currency: string;
      metadata: Record<string, unknown>;
    }> = {},
  ): Buffer {
    const data = {
      event: override.event ?? "charge.success",
      data: {
        reference: "PAY-HOOK-001",
        status: override.status ?? "success",
        amount: override.amount ?? 100000,
        currency: override.currency ?? "NGN",
        metadata: override.metadata ?? { channel: "web" },
      },
    };
    return Buffer.from(JSON.stringify(data), "utf8");
  }

  it("accepts a correctly signed payload and returns a WebhookEvent", async () => {
    const payload = buildPayload();
    const sig = signPayload(payload, webhookSecret);
    const provider = makeProvider(makeHttp(null));

    const event = await provider.parseWebhook(payload, sig);

    expect(event.event).toBe("charge.success");
    expect(event.reference).toBe("PAY-HOOK-001");
    expect(event.status).toBe("succeeded");
    expect(event.amountMinorUnits).toBe(100000);
    expect(event.currency).toBe("NGN");
    expect(event.metadata).toEqual({ channel: "web" });
  });

  it('maps success status to "succeeded" in the event', async () => {
    const payload = buildPayload({ status: "success" });
    const sig = signPayload(payload, webhookSecret);
    const provider = makeProvider(makeHttp(null));

    const event = await provider.parseWebhook(payload, sig);
    expect(event.status).toBe("succeeded");
  });

  it('maps failed status to "failed" in the event', async () => {
    const payload = buildPayload({ status: "failed" });
    const sig = signPayload(payload, webhookSecret);
    const provider = makeProvider(makeHttp(null));

    const event = await provider.parseWebhook(payload, sig);
    expect(event.status).toBe("failed");
  });

  it('maps abandoned status to "failed" in the event', async () => {
    const payload = buildPayload({ status: "abandoned" });
    const sig = signPayload(payload, webhookSecret);
    const provider = makeProvider(makeHttp(null));

    const event = await provider.parseWebhook(payload, sig);
    expect(event.status).toBe("failed");
  });

  it("defaults metadata to {} when missing", async () => {
    const data = {
      event: "charge.success",
      data: {
        reference: "REF",
        status: "success",
        amount: 1000,
        currency: "NGN",
      },
    };
    const payload = Buffer.from(JSON.stringify(data), "utf8");
    const sig = signPayload(payload, webhookSecret);
    const provider = makeProvider(makeHttp(null));

    const event = await provider.parseWebhook(payload, sig);
    expect(event.metadata).toEqual({});
  });

  it("throws WebhookVerificationError when signature is wrong", async () => {
    const payload = buildPayload();
    const wrongSig = signPayload(payload, "wrong_secret");
    const provider = makeProvider(makeHttp(null));

    await expect(provider.parseWebhook(payload, wrongSig)).rejects.toThrow(
      WebhookVerificationError,
    );
  });

  it("thrown WebhookVerificationError carries code WEBHOOK_SIGNATURE_INVALID", async () => {
    const payload = buildPayload();
    const wrongSig = signPayload(payload, "wrong_secret");
    const provider = makeProvider(makeHttp(null));

    try {
      await provider.parseWebhook(payload, wrongSig);
      fail("expected to throw");
    } catch (err) {
      expect((err as WebhookVerificationError).code).toBe(
        "WEBHOOK_SIGNATURE_INVALID",
      );
    }
  });

  it("throws WebhookVerificationError when payload was tampered after signing", async () => {
    const original = buildPayload();
    const sig = signPayload(original, webhookSecret);
    const tampered = Buffer.from(
      original.toString("utf8").replace("PAY-HOOK-001", "EVIL-REF"),
      "utf8",
    );
    const provider = makeProvider(makeHttp(null));

    await expect(provider.parseWebhook(tampered, sig)).rejects.toThrow(
      WebhookVerificationError,
    );
  });

  it("throws WebhookVerificationError for a non-hex signature string (different length)", async () => {
    const payload = buildPayload();
    const provider = makeProvider(makeHttp(null));

    await expect(
      provider.parseWebhook(payload, "not-a-valid-signature"),
    ).rejects.toThrow(WebhookVerificationError);
  });
});
