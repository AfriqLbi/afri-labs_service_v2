import { Global, Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { MongooseModule } from "@nestjs/mongoose";
import { Redis } from "ioredis";
import { ScopeContextProvider } from "./scope.context";
import { ScopeGuard } from "./scope.guard";
import { FeatureFlagGuard, REDIS_CLIENT } from "./feature-flag.guard";
import { redisClientOptions, attachRedisPing } from "../redis/redis-connection";
import {
  Country,
  CountrySchema,
} from "../../modules/organisation/schemas/country.schema";

@Global()
@Module({
  imports: [
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>("jwtSecret"),
        signOptions: { expiresIn: "15m" },
      }),
    }),
    // Country model is needed by FeatureFlagGuard for feature-flag lookups.
    MongooseModule.forFeature([{ name: Country.name, schema: CountrySchema }]),
  ],
  providers: [
    ScopeContextProvider,
    ScopeGuard,
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Redis => {
        const client = new Redis(
          config.get<string>("redisUrl") as string,
          redisClientOptions(),
        );
        attachRedisPing(client);
        return client;
      },
    },
    FeatureFlagGuard,
  ],
  exports: [
    ScopeContextProvider,
    ScopeGuard,
    JwtModule,
    FeatureFlagGuard,
    REDIS_CLIENT,
  ],
})
export class ScopeModule {}
