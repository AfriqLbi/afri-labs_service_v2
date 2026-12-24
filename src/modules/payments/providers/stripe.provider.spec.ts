import * as crypto from 'crypto';
import { ConfigService } from '@nestjs/config';
import { StripeProvider, HttpClient } from './stripe.provider';
import { WebhookVerificationError } from '../payment-provider.interface';

// ─── helpers ──────────────────────────────────────────────────────────────────

function makeConfig(secretKey = 'sk_test_secret', webhookSecret = 'whsec_test'): ConfigService {
  return {
    get: (key: string) => {
      if (key === 'stripe.secretKey') return secretKey;
      if (key === 'stripe.webhookSecret') return webhookSecret;
      return undefined;
    },
  } as unknown as ConfigService;
}

function basicAuth(secretKey: string): string {
  return `Basic ${Buffer.from(`${secretKey}:`).toString('base64')}`;
}

function makeStripeSignature(payload: Buffer, secret: string, timestamp: number): string {
  const signedPayload = `${timestamp}.${payload.toString('utf8')}`;
  const hmac = crypto.createHmac('sha256', secret).update(signedPayload).digest('hex');
  return `t=${timestamp},v1=${hmac}`;
}

// ─── initiate ─────────────────────────────────────────────────────────────────

describe('StripeProvider.initiate()', () => {
  it('calls the correct URL with Basic auth and form-encoded body', async () => {
    const SECRET = 'sk_test_key123';
    let capturedUrl = '';
    let capturedOptions: Parameters<HttpClient>[1] | undefined;

    const http: HttpClient = async (url, options) => {
      capturedUrl = url;
      capturedOptions = options;
      return { data: { id: 'pi_abc123', client_secret: 'pi_abc123_secret_xyz' } };
    };

    const provider = (() => { const _p = new StripeProvider(makeConfig(SECRET)); _p.http = http; return _p; })();
    const result = await provider.initiate({
      orderId: 'order-001',
      amountMinorUnits: 150000,
      currency: 'ngn',
      customerEmail: 'customer@example.com',
      returnUrl: 'https://app.example.com/return',
      metadata: { storeId: 'store-42', channel: 'web' },
    });

    expect(capturedUrl).toBe('https://api.stripe.com/v1/payment_intents');
    expect(capturedOptions!.method).toBe('POST');
    expect(capturedOptions!.headers['Authorization']).toBe(basicAuth(SECRET));
    expect(capturedOptions!.headers['Content-Type']).toBe('application/x-www-form-urlencoded');

    // Verify the form-encoded body
    const params = new URLSearchParams(capturedOptions!.body ?? '');
    expect(params.get('amount')).toBe('150000');
    expect(params.get('currency')).toBe('ngn');
    expect(params.get('metadata[orderId]')).toBe('order-001');
    expect(params.get('metadata[storeId]')).toBe('store-42');

    expect(result.reference).toBe('pi_abc123');
    expect(result.clientSecret).toBe('pi_abc123_secret_xyz');
    expect(result.paymentUrl).toBeUndefined();
  });

  it('uses empty string for storeId when not in metadata', async () => {
    let capturedBody = '';
    const http: HttpClient = async (_url, options) => {
      capturedBody = options.body ?? '';
      return { data: { id: 'pi_x', client_secret: 'secret_x' } };
    };

    const provider = (() => { const _p = new StripeProvider(makeConfig()); _p.http = http; return _p; })();
    await provider.initiate({
      orderId: 'order-002',
      amountMinorUnits: 5000,
      currency: 'usd',
      customerEmail: 'x@example.com',
      returnUrl: 'https://example.com',
      metadata: {},
    });

    const params = new URLSearchParams(capturedBody);
    expect(params.get('metadata[storeId]')).toBe('');
  });
});

// ─── verify ───────────────────────────────────────────────────────────────────

describe('StripeProvider.verify()', () => {
  const SECRET = 'sk_test_verify';

  async function callVerify(stripeStatus: string, created = 1700000000) {
    const http: HttpClient = async () => ({
      data: {
        id: 'pi_verify1',
        status: stripeStatus,
        amount: 20000,
        currency: 'usd',
        created,
      },
    });
    const provider = (() => { const _p = new StripeProvider(makeConfig(SECRET)); _p.http = http; return _p; })();
    return provider.verify('pi_verify1');
  }

  it('maps "succeeded" → succeeded and sets paidAt', async () => {
    const result = await callVerify('succeeded', 1700000000);
    expect(result.status).toBe('succeeded');
    expect(result.paidAt).toBeInstanceOf(Date);
    expect(result.paidAt!.getTime()).toBe(1700000000 * 1000);
  });

  it('maps "canceled" → failed', async () => {
    const result = await callVerify('canceled');
    expect(result.status).toBe('failed');
    expect(result.paidAt).toBeUndefined();
  });

  it('maps "payment_failed" → failed', async () => {
    const result = await callVerify('payment_failed');
    expect(result.status).toBe('failed');
  });

  it('maps "requires_action" → pending', async () => {
    const result = await callVerify('requires_action');
    expect(result.status).toBe('pending');
    expect(result.paidAt).toBeUndefined();
  });

  it('maps "requires_payment_method" → pending', async () => {
    const result = await callVerify('requires_payment_method');
    expect(result.status).toBe('pending');
  });

  it('returns amountMinorUnits directly from Stripe amount (no conversion)', async () => {
    const result = await callVerify('succeeded');
    expect(result.amountMinorUnits).toBe(20000);
  });

  it('calls the correct URL with Basic auth', async () => {
    let capturedUrl = '';
    let capturedAuth = '';
    const http: HttpClient = async (url, options) => {
      capturedUrl = url;
      capturedAuth = options.headers['Authorization'] ?? '';
      return { data: { id: 'pi_z', status: 'succeeded', amount: 100, currency: 'usd', created: 1 } };
    };
    const provider = (() => { const _p = new StripeProvider(makeConfig(SECRET)); _p.http = http; return _p; })();
    await provider.verify('pi_z');

    expect(capturedUrl).toBe('https://api.stripe.com/v1/payment_intents/pi_z');
    expect(capturedAuth).toBe(basicAuth(SECRET));
  });
});

// ─── refund ───────────────────────────────────────────────────────────────────

describe('StripeProvider.refund()', () => {
  it('posts to /v1/refunds with correct form-encoded body and returns shape', async () => {
    let capturedUrl = '';
    let capturedBody = '';

    const http: HttpClient = async (url, options) => {
      capturedUrl = url;
      capturedBody = options.body ?? '';
      return { data: { id: 're_abc', status: 'succeeded' } };
    };

    const provider = (() => { const _p = new StripeProvider(makeConfig('sk_test_refund')); _p.http = http; return _p; })();
    const result = await provider.refund('pi_ref001', 7500);

    expect(capturedUrl).toBe('https://api.stripe.com/v1/refunds');

    const params = new URLSearchParams(capturedBody);
    expect(params.get('payment_intent')).toBe('pi_ref001');
    expect(params.get('amount')).toBe('7500');

    expect(result.refundReference).toBe('re_abc');
    expect(result.status).toBe('succeeded');
    expect(result.amountMinorUnits).toBe(7500);
  });

  it('maps non-succeeded refund status to "pending"', async () => {
    const http: HttpClient = async () => ({
      data: { id: 're_pending', status: 'pending' },
    });

    const provider = (() => { const _p = new StripeProvider(makeConfig()); _p.http = http; return _p; })();
    const result = await provider.refund('pi_ref002', 3000);

    expect(result.status).toBe('pending');
  });

  it('uses Basic auth header', async () => {
    const SECRET = 'sk_test_refund_auth';
    let capturedAuth = '';
    const http: HttpClient = async (_url, options) => {
      capturedAuth = options.headers['Authorization'] ?? '';
      return { data: { id: 're_x', status: 'succeeded' } };
    };

    const provider = (() => { const _p = new StripeProvider(makeConfig(SECRET)); _p.http = http; return _p; })();
    await provider.refund('pi_x', 1000);

    expect(capturedAuth).toBe(basicAuth(SECRET));
  });
});

// ─── parseWebhook ─────────────────────────────────────────────────────────────

describe('StripeProvider.parseWebhook()', () => {
  const WEBHOOK_SECRET = 'whsec_test_signing_secret';

  function makePayload(
    type: string,
    piStatus: string,
    amount = 50000,
    currency = 'ngn',
    metadata: Record<string, unknown> = { orderId: 'order-99' },
  ): Buffer {
    return Buffer.from(
      JSON.stringify({
        type,
        data: {
          object: {
            id: 'pi_webhook_pi',
            status: piStatus,
            amount,
            currency,
            metadata,
          },
        },
      }),
      'utf8',
    );
  }

  it('accepts a correctly signed payload and returns a normalised WebhookEvent', async () => {
    const provider = new StripeProvider(makeConfig('sk_x', WEBHOOK_SECRET));
    const payload = makePayload('payment_intent.succeeded', 'succeeded');
    const ts = Math.floor(Date.now() / 1000);
    const sig = makeStripeSignature(payload, WEBHOOK_SECRET, ts);

    const event = await provider.parseWebhook(payload, sig);

    expect(event.event).toBe('payment_intent.succeeded');
    expect(event.reference).toBe('pi_webhook_pi');
    expect(event.status).toBe('succeeded');
    expect(event.amountMinorUnits).toBe(50000);
    expect(event.currency).toBe('ngn');
    expect(event.metadata).toEqual({ orderId: 'order-99' });
  });

  it('throws WebhookVerificationError for a wrong signature', async () => {
    const provider = new StripeProvider(makeConfig('sk_x', WEBHOOK_SECRET));
    const payload = makePayload('payment_intent.succeeded', 'succeeded');
    const ts = Math.floor(Date.now() / 1000);
    const sig = makeStripeSignature(payload, 'wrong_secret', ts);

    await expect(provider.parseWebhook(payload, sig)).rejects.toThrow(
      WebhookVerificationError,
    );
  });

  it('throws WebhookVerificationError with correct code', async () => {
    const provider = new StripeProvider(makeConfig('sk_x', WEBHOOK_SECRET));
    const payload = makePayload('payment_intent.failed', 'payment_failed');
    const badSig = `t=${Date.now()},v1=deadbeefdeadbeef`;

    try {
      await provider.parseWebhook(payload, badSig);
      fail('Should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(WebhookVerificationError);
      expect((err as WebhookVerificationError).code).toBe('WEBHOOK_SIGNATURE_INVALID');
    }
  });

  it('throws WebhookVerificationError for a missing "t" component', async () => {
    const provider = new StripeProvider(makeConfig('sk_x', WEBHOOK_SECRET));
    const payload = makePayload('payment_intent.succeeded', 'succeeded');
    const malformed = 'v1=somehex';

    await expect(provider.parseWebhook(payload, malformed)).rejects.toThrow(
      WebhookVerificationError,
    );
  });

  it('throws WebhookVerificationError for a missing "v1" component', async () => {
    const provider = new StripeProvider(makeConfig('sk_x', WEBHOOK_SECRET));
    const payload = makePayload('payment_intent.succeeded', 'succeeded');
    const malformed = `t=${Math.floor(Date.now() / 1000)}`;

    await expect(provider.parseWebhook(payload, malformed)).rejects.toThrow(
      WebhookVerificationError,
    );
  });

  it('throws WebhookVerificationError for an empty signature string', async () => {
    const provider = new StripeProvider(makeConfig('sk_x', WEBHOOK_SECRET));
    const payload = makePayload('payment_intent.succeeded', 'succeeded');

    await expect(provider.parseWebhook(payload, '')).rejects.toThrow(
      WebhookVerificationError,
    );
  });

  it('maps "canceled" PaymentIntent status → "failed" in webhook event', async () => {
    const provider = new StripeProvider(makeConfig('sk_x', WEBHOOK_SECRET));
    const payload = makePayload('payment_intent.canceled', 'canceled');
    const ts = Math.floor(Date.now() / 1000);
    const sig = makeStripeSignature(payload, WEBHOOK_SECRET, ts);

    const event = await provider.parseWebhook(payload, sig);
    expect(event.status).toBe('failed');
  });

  it('maps unknown PaymentIntent status → "failed" in webhook event', async () => {
    const provider = new StripeProvider(makeConfig('sk_x', WEBHOOK_SECRET));
    const payload = makePayload('payment_intent.processing', 'processing');
    const ts = Math.floor(Date.now() / 1000);
    const sig = makeStripeSignature(payload, WEBHOOK_SECRET, ts);

    const event = await provider.parseWebhook(payload, sig);
    expect(event.status).toBe('failed');
  });

  it('defaults metadata to {} when absent from the event object', async () => {
    const provider = new StripeProvider(makeConfig('sk_x', WEBHOOK_SECRET));
    const payload = Buffer.from(
      JSON.stringify({
        type: 'charge.refunded',
        data: {
          object: {
            id: 'ch_abc',
            status: 'succeeded',
            amount: 10000,
            currency: 'usd',
            // no metadata field
          },
        },
      }),
      'utf8',
    );
    const ts = Math.floor(Date.now() / 1000);
    const sig = makeStripeSignature(payload, WEBHOOK_SECRET, ts);

    const event = await provider.parseWebhook(payload, sig);
    expect(event.metadata).toEqual({});
  });
});

