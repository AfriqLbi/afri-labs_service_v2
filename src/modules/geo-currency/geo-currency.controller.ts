import {
  Body,
  Controller,
  Get,
  Headers,
  Ip,
  Patch,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { Request } from "express";
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
} from "@nestjs/swagger";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { RolesGuard } from "../auth/guards/roles.guard";
import { ScopeGuard } from "../../core/scope/scope.guard";
import { Roles } from "../../shared/decorators/roles.decorator";
import { Public } from "../../shared/decorators/public.decorator";
import { GeoCurrencyService } from "./geo-currency.service";
import {
  CurrencyConfig,
  CurrencyConfigDocument,
} from "./schemas/currency-config.schema";

/**
 * Storefront geo/FX compatibility surface (v1 shape under /api/v1):
 *   GET  /geo/context — detected country + suggested currency + rates + config
 *   GET  /fx/rates    — rate list for the CurrencyProvider
 *   GET  /fx/detect   — legacy currency-only detection
 */
@ApiTags("Geo / FX")
@Controller()
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class GeoCurrencyController {
  constructor(private readonly service: GeoCurrencyService) {}

  @Public()
  @Get("geo/context")
  @ApiOperation({
    summary: "Detected country, suggested currency, FX rates, and currency config",
  })
  getGeoContext(
    @Ip() ip: string,
    @Headers("x-geo-country") geoCountry: string | undefined,
    @Headers("x-vercel-ip-country") vercelCountry: string | undefined,
    @Headers("cf-ipcountry") cfCountry: string | undefined,
    @Req() req: Request,
  ) {
    const forwarded = req.headers["x-forwarded-for"];
    const realIp =
      (typeof forwarded === "string" ? forwarded.split(",")[0].trim() : null) ??
      ip;
    return this.service.getGeoContext(
      realIp,
      geoCountry ?? vercelCountry ?? cfCountry,
    );
  }

  @Public()
  @Get("fx/rates")
  @ApiOperation({ summary: "FX rates relative to NGN" })
  getRates() {
    return this.service.getRates();
  }

  @Public()
  @Get("fx/detect")
  @ApiOperation({ summary: "Detect suggested display currency for the caller" })
  detectCurrency(
    @Ip() ip: string,
    @Headers("x-geo-country") geoCountry: string | undefined,
    @Req() req: Request,
  ) {
    const forwarded = req.headers["x-forwarded-for"];
    const realIp =
      (typeof forwarded === "string" ? forwarded.split(",")[0].trim() : null) ??
      ip;
    return this.service.detectCurrency(realIp, geoCountry);
  }
}

/** Admin currency configuration (v1 /admin/currency-config shape). */
@ApiTags("Admin — Currency Config")
@Controller("admin/currency-config")
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class AdminCurrencyConfigController {
  constructor(private readonly service: GeoCurrencyService) {}

  @Get()
  @Roles("super_admin", "finance", "country_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Read the global currency config singleton" })
  get() {
    return this.service.getConfig();
  }

  @Patch()
  @Roles("super_admin", "finance")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Update the global currency config singleton" })
  @ApiOkResponse({ description: "Updated config" })
  update(@Body() dto: Partial<CurrencyConfig>) {
    return this.service.updateConfig(dto as Partial<CurrencyConfigDocument>);
  }
}