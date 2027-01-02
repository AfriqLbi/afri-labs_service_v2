import { Module, NestModule, MiddlewareConsumer } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { MongooseModule } from "@nestjs/mongoose";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { configuration, validationSchema } from "./core/config";
import { CoreModule } from "./core/core.module";
import { GeoIpMiddleware } from "./core/middleware/geoip.middleware";
import { JwtAuthGuard } from "./modules/auth/guards/jwt-auth.guard";
import { RolesGuard } from "./modules/auth/guards/roles.guard";
import { ScopeGuard } from "./core/scope/scope.guard";
import { OrganisationModule } from "./modules/organisation/organisation.module";
import { AuthModule } from "./modules/auth/auth.module";
import { CatalogueModule } from "./modules/catalogue/catalogue.module";
import { PricingModule } from "./modules/pricing/pricing.module";
import { InventoryModule } from "./modules/inventory/inventory.module";
import { OrdersModule } from "./modules/orders/orders.module";
import { PaymentsModule } from "./modules/payments/payments.module";
import { NotificationsModule } from "./modules/notifications/notifications.module";
import { CustomRequestsModule } from "./modules/custom-requests/custom-requests.module";
import { DeliveryModule } from "./modules/delivery/delivery.module";
import { ProductionModule } from "./modules/production/production.module";
import { PosModule } from "./modules/pos/pos.module";
import { ReturnsModule } from "./modules/returns/returns.module";
import { SupportModule } from "./modules/support/support.module";
import { TransfersModule } from "./modules/transfers/transfers.module";
import { StockCountsModule } from "./modules/stock-counts/stock-counts.module";
import { SuppliersModule } from "./modules/suppliers/suppliers.module";
import { PurchaseOrdersModule } from "./modules/purchase-orders/purchase-orders.module";
import { SalesEventsModule } from "./modules/sales-events/sales-events.module";
import { CouponsModule } from "./modules/coupons/coupons.module";
import { StoreCreditModule } from "./modules/store-credit/store-credit.module";
import { GroupOrdersModule } from "./modules/group-orders/group-orders.module";
import { ReconciliationModule } from "./modules/reconciliation/reconciliation.module";
import { AlterationsModule } from "./modules/alterations/alterations.module";
import { AccountingModule } from "./modules/accounting/accounting.module";
import { LoyaltyModule } from "./modules/loyalty/loyalty.module";
import { NewslettersModule } from "./modules/newsletters/newsletters.module";
import { ReportsModule } from "./modules/reports/reports.module";
import { MeasurementProfilesModule } from "./modules/measurement-profiles/measurement-profiles.module";
import { LookbooksModule } from "./modules/lookbooks/lookbooks.module";
import { GeoCurrencyModule } from "./modules/geo-currency/geo-currency.module";
import { AnalyticsModule } from "./modules/analytics/analytics.module";
import { CartModule } from "./modules/cart/cart.module";

@Module({
  imports: [
    EventEmitterModule.forRoot(),
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema,
      load: [configuration],
      validationOptions: {
        allowUnknown: true,
        abortEarly: false,
      },
    }),
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        uri: config.get<string>("databaseUrl"),
      }),
    }),
    CoreModule,
    OrganisationModule,
    AuthModule,
    CatalogueModule,
    PricingModule,
    InventoryModule,
    OrdersModule,
    PaymentsModule,
    NotificationsModule,
    CustomRequestsModule,
    DeliveryModule,
    ProductionModule,
    PosModule,
    ReturnsModule,
    SupportModule,
    TransfersModule,
    StockCountsModule,
    SuppliersModule,
    PurchaseOrdersModule,
    SalesEventsModule,
    CouponsModule,
    StoreCreditModule,
    GroupOrdersModule,
    ReconciliationModule,
    AlterationsModule,
    AccountingModule,
    LoyaltyModule,
    NewslettersModule,
    ReportsModule,
    MeasurementProfilesModule,
    LookbooksModule,
    GeoCurrencyModule,
    AnalyticsModule,
    CartModule,
  ],
  /**
   * Global guard chain — applied to every route in every module.
   *
   * Order matters: JwtAuthGuard runs first (verifies the JWT and rejects
   * anonymous requests on non-@Public routes), then ScopeGuard (extracts
   * roles/storeIds/countryIds from the token and attaches ScopeContext to the
   * request), then RolesGuard (checks @Roles() metadata against the context).
   *
   * Routes decorated with @Public() skip all three guards.
   * Routes with no @Roles() decorator pass the RolesGuard automatically.
   */
  providers: [
    // Guards registered as global APP_GUARD.
    // useExisting points to the DI-managed instances already provided and
    // exported by their respective modules (ScopeModule, AuthModule) so that
    // all constructor dependencies (Reflector, JwtService, ScopeContextProvider,
    // ConfigService) are resolved in the correct module injector context.
    { provide: APP_GUARD, useExisting: JwtAuthGuard },
    { provide: APP_GUARD, useExisting: ScopeGuard },
    { provide: APP_GUARD, useExisting: RolesGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(GeoIpMiddleware).forRoutes("*");
  }
}
