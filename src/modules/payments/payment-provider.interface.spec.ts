/**
 * Contract-pinning spec for the PaymentProvider abstraction.
 * Validating: Requirements 28.1, 28.2 (interface shape and implementability).
 *
 * Compile-time assertions prove the documented shapes satisfy the interface;
 * runtime smoke assertions prove a representative implementation behaves as
 * declared (minor-unit integers, webhook verification error path).
 */
import {
  InitiateParams,
  InitiateResult,
  PaymentProvider,
  PaymentProviderName,
  RefundResult,
  VerifyResult,
  WebhookEvent,
  WebhookVerificationError,
} from './payment-provider.interface';

/** Minimal in-memory provider used to pin the contract. */
class FakeProvider implements PaymentProvider {
  readonly name: PaymentProviderName = 'paystack';

  async initiate(params: InitiateParams): Promise<InitiateResult> {
    return { reference: `ref-${params.orderId}`, paymentUrl: 'https://pay.test/x' };
  }

  async verify(reference: string): Promise<VerifyResult> {
    return {
      reference,
      status: 'succeeded',
      amountMinorUnits: 150000,
      currency: 'NGN',
      paidAt: new Date('2024-01-15T10:30:00.000Z'),
    };
  }

  async refund(reference: string, amountMinorUnits: number): Promise<RefundResult> {
    return {
      refundReference: `rf-${reference}`,
      status: 'pending',
      amountMinorUnits,
    };
  }

  async parseWebhook(payload: Buffer, signature: string): Promise<WebhookEvent> {
    if (signature !== 'valid') throw new WebhookVerificationError();
    const body = JSON.parse(payload.toString('utf8')) as {
      event: string;
      data: { reference: string; amount: number };
    };
    return {
      event: body.event,
      reference: body.data.reference,
      status: 'succeeded',
      amountMinorUnits: body.data.amount,
      currency: 'NGN',
      metadata: {},
    };
  }
}

// Compile-time assertions: the documented shapes are assignable to the contract.
const provider: PaymentProvider = new FakeProvider();
const providerName: PaymentProviderName = provider.name;
type NameUnionCheck = PaymentProviderName extends 'paystack' | 'flutterwave' | 'stripe'
  ? true
  : never;
const nameUnionHolds: NameUnionCheck = true;

describe('PaymentProvider interface (Requirement 28.1)', () => {
  const fake = new FakeProvider();

  it('exposes the four contract methods and a gateway name', () => {
    expect(typeof fake.initiate).toBe('function');
    expect(typeof fake.verify).toBe('function');
    expect(typeof fake.refund).toBe('function');
    expect(typeof fake.parseWebhook).toBe('function');
    expect(providerName).toBe('paystack');
    expect(nameUnionHolds).toBe(true);
  });

  it('initiate returns a reference with exactly one of paymentUrl/clientSecret populated', async () => {
    const result = await fake.initiate({
      orderId: 'order-1',
      amountMinorUnits: 150000,
      currency: 'NGN',
      customerEmail: 'guest@example.com',
      returnUrl: 'https://app.test/return',
      metadata: { orderId: 'order-1' },
    });
    expect(result.reference).toBe('ref-order-1');
    expect(result.paymentUrl).toBe('https://pay.test/x');
    expect(result.clientSecret).toBeUndefined();
  });

  it('verify returns a read-only status result with integer minor units', async () => {
    const result = await fake.verify('ref-order-1');
    expect(result.status).toBe('succeeded');
    expect(Number.isInteger(result.amountMinorUnits)).toBe(true);
    expect(result.paidAt).toBeInstanceOf(Date);
  });

  it('refund returns a refund reference carrying the requested minor-unit amount', async () => {
    const result = await fake.refund('ref-order-1', 50000);
    expect(result.status).toBe('pending');
    expect(Number.isInteger(result.amountMinorUnits)).toBe(true);
    expect(result.refundReference).toContain('ref-order-1');
  });

  it('parseWebhook returns a normalised event for a valid signature', async () => {
    const payload = Buffer.from(
      JSON.stringify({ event: 'charge.success', data: { reference: 'ref-order-1', amount: 150000 } }),
    );
    const event = await fake.parseWebhook(payload, 'valid');
    expect(event.reference).toBe('ref-order-1');
    expect(event.status).toBe('succeeded');
    expect(Number.isInteger(event.amountMinorUnits)).toBe(true);
  });

  it('parseWebhook throws WebhookVerificationError on signature mismatch', async () => {
    const payload = Buffer.from('{}');
    await expect(fake.parseWebhook(payload, 'tampered')).rejects.toBeInstanceOf(
      WebhookVerificationError,
    );
  });

  it('WebhookVerificationError carries a stable code for endpoint mapping', () => {
    const err = new WebhookVerificationError();
    expect(err.code).toBe('WEBHOOK_SIGNATURE_INVALID');
    expect(err).toBeInstanceOf(Error);
  });
});
