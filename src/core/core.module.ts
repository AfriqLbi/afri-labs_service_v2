import {
  Global,
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from "@nestjs/common";
import { RequestIdMiddleware } from "./logging/request-id.middleware";
import { SlowRequestMiddleware } from "./middleware/slow-request.middleware";
import { AppLoggerService } from "./logging/logger.service";
import { QueuesModule } from "./queues/queues.module";
import { IdempotencyModule } from "./idempotency/idempotency.module";
import { AuditModule } from "./audit/audit.module";
import { ScopeModule } from "./scope/scope.module";
import { HealthController } from "./health/health.controller";

@Global()
@Module({
  imports: [QueuesModule, IdempotencyModule, AuditModule, ScopeModule],
  providers: [AppLoggerService, SlowRequestMiddleware],
  exports: [
    AppLoggerService,
    QueuesModule,
    IdempotencyModule,
    AuditModule,
    ScopeModule,
  ],
  controllers: [HealthController],
})
export class CoreModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(RequestIdMiddleware, SlowRequestMiddleware)
      .forRoutes({ path: "*", method: RequestMethod.ALL });
  }
}
