import { FactoryProvider } from '@nestjs/common';
import { PaymentProvider } from './payment-provider.interface';
import { PaystackProvider } from './providers/paystack.provider';
import { FlutterwaveProvider } from './providers/flutterwave.provider';
import { StripeProvider } from './providers/stripe.provider';

/** DI injection token for the provider registry Map. */
export const PAYMENT_PROVIDER_REGISTRY = 'PAYMENT_PROVIDER_REGISTRY';

/** Type alias for the registry map. */
export type PaymentProviderRegistry = Map<string, PaymentProvider>;

/**
 * Factory provider that builds a Map of all three payment gateway adapters.
 * Keyed by the gateway name string used in `Country.gatewayPriority[]`.
 *
 * Validates: Requirements 28.3, 28.4
 */
export const paymentProviderRegistryProvider: FactoryProvider<PaymentProviderRegistry> =
  {
    provide: PAYMENT_PROVIDER_REGISTRY,
    useFactory: (
      paystack: PaystackProvider,
      flutterwave: FlutterwaveProvider,
      stripe: StripeProvider,
    ): PaymentProviderRegistry =>
      new Map<string, PaymentProvider>([
        ['paystack', paystack],
        ['flutterwave', flutterwave],
        ['stripe', stripe],
      ]),
    inject: [PaystackProvider, FlutterwaveProvider, StripeProvider],
  };
