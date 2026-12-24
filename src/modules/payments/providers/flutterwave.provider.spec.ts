import { ConfigService } from '@nestjs/config';
import { FlutterwaveProvider, HttpClient } from './flutterwave.provider';
import { WebhookVerificationError } from '../payment-provider.interface';

// ─── helpers ────────────────────────────────────────────────────────────────

function makeConfig(secretKey = 'fw-secret', webhookSecret = 'fw-hook-secret'): ConfigService {
  const map: Record<string, string> = {
    'flutterwave.secretKey': secretKey,
    'flutterwave.webhookSecret': webhookSecret,
  };
  return { get: (key: string) => map[key] } as unknown as ConfigService;
}

function makeHttp(response: unknown): jest.Mock {
  return jest.fn().mockResolvedValue({ data: response });
}

// ─── initiate ───────────────────────────────────────────────────────────────

describe('FlutterwaveProvider.initiate()', () => {
  it('calls the correct Flutterwave URL with Bearer auth', async () => {
    const http = makeHttp({ data: { link: 'https://pay.flutterwave.com/x' } }) as unknown as HttpClient;
    const provider = (() => { const _p = new FlutterwaveProvider(makeConfig()); _p.http = http; return _p; })();

    await provider.initiate({
      orderId: 'order-001',
      amountMinorUnits: 150000,
      currency: 'NGN',
      customerEmail: 'buyer@example.com',
      returnUrl: 'https://app.labi.ng/return',
      metadata: { storeId: 'store-1' },
    });

    const [url, opts] = (http as jest.Mock).mock.calls[0] as [string, { method: string; headers: Record<string, string>; body: string }];
    expect(url).toBe('https://api.flutterwave.com/v3/payments');
    expect(opts.method).toBe('POST');
    expect(opts.headers['Authorization']).toBe('Bearer fw-secret');
  });

  it('converts minor units to major units in the request body', async () => {
    const http = makeHttp({ data: { link: 'https://pay.flutterwave.com/x' } }) as unknown as HttpClient;
    const provider = (() => { const _p = new FlutterwaveProvider(makeConfig()); _p.http = http; return _p; })();

    await provider.initiate({
      orderId: 'order-002',
      amountMinorUnits: 200000,   // 2000 NGN
      currency: 'NGN',
      customerEmail: 'buyer@example.com',
      returnUrl: 'https://app.labi.ng/return',
      metadata: {},
    });

    const [, opts] = (http as jest.Mock).mock.calls[0] as [string, { body: string }];
    const body = JSON.parse(opts.body) as { amount: number };
    expect(body.amount).toBe(2000);   // 200000 / 100
  });

  it('returns the reference equal to orderId and paymentUrl from data.link', async () => {
    const http = makeHttp({ data: { link: 'https://pay.flutterwave.com/abc' } }) as unknown as HttpClient;
    const provider = (() => { const _p = new FlutterwaveProvider(makeConfig()); _p.http = http; return _p; })();

    const result = await provider.initiate({
      orderId: 'order-003',
      amountMinorUnits: 50000,
      currency: 'NGN',
      customerEmail: 'buyer@example.com',
      returnUrl: 'https://app.labi.ng/return',
      metadata: {},
    });

    expect(result.reference).toBe('order-003');
    expect(result.paymentUrl).toBe('https://pay.flutterwave.com/abc');
  });
});

// ─── verify ─────────────────────────────────────────────────────────────────

describe('FlutterwaveProvider.verify()', () => {
  const cases: Array<[string, 'succeeded' | 'failed' | 'pending']> = [
    ['successful', 'succeeded'],
    ['failed', 'failed'],
    ['pending', 'pending'],
    ['new', 'pending'],
  ];

  it.each(cases)('maps Flutterwave status "%s" → "%s"', async (fwStatus, expected) => {
    const http = makeHttp({
      data: { tx_ref: 'ref-1', status: fwStatus, amount: 1500, currency: 'NGN' },
    }) as unknown as HttpClient;
    const provider = (() => { const _p = new FlutterwaveProvider(makeConfig()); _p.http = http; return _p; })();

    const result = await provider.verify('ref-1');
    expect(result.status).toBe(expected);
  });

  it('converts major-unit amount back to minor units', async () => {
    const http = makeHttp({
      data: { tx_ref: 'ref-2', status: 'successful', amount: 1500.0, currency: 'NGN' },
    }) as unknown as HttpClient;
    const provider = (() => { const _p = new FlutterwaveProvider(makeConfig()); _p.http = http; return _p; })();

    const result = await provider.verify('ref-2');
    expect(result.amountMinorUnits).toBe(150000);  // 1500 * 100
  });

  it('calls the verify endpoint with the encoded reference', async () => {
    const http = makeHttp({
      data: { tx_ref: 'ref-3', status: 'successful', amount: 100, currency: 'NGN' },
    }) as unknown as HttpClient;
    const provider = (() => { const _p = new FlutterwaveProvider(makeConfig()); _p.http = http; return _p; })();

    await provider.verify('ref-3');
    const [url] = (http as jest.Mock).mock.calls[0] as [string];
    expect(url).toBe('https://api.flutterwave.com/v3/transactions/ref-3/verify');
  });
});

// ─── refund ──────────────────────────────────────────────────────────────────

describe('FlutterwaveProvider.refund()', () => {
  it('calls the refund endpoint with correct URL and major-unit amount', async () => {
    const http = makeHttp({ data: { id: 999 } }) as unknown as HttpClient;
    const provider = (() => { const _p = new FlutterwaveProvider(makeConfig()); _p.http = http; return _p; })();

    await provider.refund('txn-456', 50000);

    const [url, opts] = (http as jest.Mock).mock.calls[0] as [string, { method: string; body: string }];
    expect(url).toBe('https://api.flutterwave.com/v3/transactions/txn-456/refunds');
    expect(opts.method).toBe('POST');
    const body = JSON.parse(opts.body) as { amount: number };
    expect(body.amount).toBe(500);   // 50000 / 100
  });

  it('returns the refund reference as a string and echoes amountMinorUnits', async () => {
    const http = makeHttp({ data: { id: 42 } }) as unknown as HttpClient;
    const provider = (() => { const _p = new FlutterwaveProvider(makeConfig()); _p.http = http; return _p; })();

    const result = await provider.refund('txn-789', 10000);
    expect(result.refundReference).toBe('42');
    expect(result.status).toBe('pending');
    expect(result.amountMinorUnits).toBe(10000);
  });
});

// ─── parseWebhook ────────────────────────────────────────────────────────────

describe('FlutterwaveProvider.parseWebhook()', () => {
  const webhookSecret = 'my-webhook-secret';

  function makePayload(overrides?: object): Buffer {
    const event = {
      event: 'charge.completed',
      data: {
        tx_ref: 'txref-99',
        status: 'successful',
        amount: 1000,
        currency: 'NGN',
        meta: { orderId: 'order-99' },
      },
      ...overrides,
    };
    return Buffer.from(JSON.stringify(event), 'utf8');
  }

  it('accepts a matching verif-hash signature', async () => {
    const provider = new FlutterwaveProvider(makeConfig('fw-key', webhookSecret));
    const payload = makePayload();
    const result = await provider.parseWebhook(payload, webhookSecret);

    expect(result.event).toBe('charge.completed');
    expect(result.reference).toBe('txref-99');
    expect(result.status).toBe('succeeded');
    expect(result.amountMinorUnits).toBe(100000);  // 1000 * 100
    expect(result.currency).toBe('NGN');
    expect(result.metadata).toEqual({ orderId: 'order-99' });
  });

  it('throws WebhookVerificationError with code WEBHOOK_SIGNATURE_INVALID on mismatch', async () => {
    const provider = new FlutterwaveProvider(makeConfig('fw-key', webhookSecret));
    const payload = makePayload();

    await expect(provider.parseWebhook(payload, 'wrong-secret')).rejects.toThrow(
      WebhookVerificationError,
    );

    await expect(provider.parseWebhook(payload, 'wrong-secret')).rejects.toMatchObject({
      code: 'WEBHOOK_SIGNATURE_INVALID',
    });
  });

  it('maps failed status correctly in webhook', async () => {
    const provider = new FlutterwaveProvider(makeConfig('fw-key', webhookSecret));
    const payload = makePayload({
      data: { tx_ref: 'txref-100', status: 'failed', amount: 500, currency: 'NGN' },
    });
    const result = await provider.parseWebhook(payload, webhookSecret);
    expect(result.status).toBe('failed');
  });

  it('defaults metadata to empty object when meta is absent', async () => {
    const provider = new FlutterwaveProvider(makeConfig('fw-key', webhookSecret));
    const rawEvent = {
      event: 'charge.completed',
      data: { tx_ref: 'txref-101', status: 'successful', amount: 100, currency: 'NGN' },
    };
    const payload = Buffer.from(JSON.stringify(rawEvent), 'utf8');
    const result = await provider.parseWebhook(payload, webhookSecret);
    expect(result.metadata).toEqual({});
  });
});

