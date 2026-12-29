import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { BullModule } from "@nestjs/bullmq";
import { AuthModule } from "../auth/auth.module";
import { FxRate, FxRateSchema } from "./schemas/fx-rate.schema";
import {
  CurrencyConfig,
  CurrencyConfigSchema,
} from "./schemas/currency-config.schema";
import { GeoCurrencyService } from "./geo-currency.service";
import {
  GeoCurrencyController,
  AdminCurrencyConfigController,
} from "./geo-currency.controller";
import { RefreshFxProcessor } from "./processors/refresh-fx.processor";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: FxRate.name, schema: FxRateSchema },
      { name: CurrencyConfig.name, schema: CurrencyConfigSchema },
    ]),
    BullModule.registerQueue({ name: QUEUE_NAMES.FX }),
    AuthModule,
  ],
  controllers: [GeoCurrencyController, AdminCurrencyConfigController],
  providers: [GeoCurrencyService, RefreshFxProcessor],
  exports: [GeoCurrencyService],
})
export class GeoCurrencyModule {}
