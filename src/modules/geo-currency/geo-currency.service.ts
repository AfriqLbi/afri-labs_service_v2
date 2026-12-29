import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { InjectQueue } from "@nestjs/bullmq";
import { Model } from "mongoose";
import { Queue } from "bullmq";
import * as geoip from "geoip-lite";
import { FxRate, FxRateDocument } from "./schemas/fx-rate.schema";
import {
  CurrencyConfig,
  CurrencyConfigDocument,
} from "./schemas/currency-config.schema";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

/** BullMQ job name for the repeatable four-hour FX refresh. */
const REFRESH_FX_JOB_NAME = "refresh_fx_rates";

export const SUPPORTED_CURRENCIES = [
  "NGN",
  "USD",
  "GBP",
  "EUR",
  "GHS",
  "KES",
  "ZAR",
] as const;

export type GeoCurrencyRate = {
  currency: string;
  rate: number;
  symbol: string;
  flag: string;
};

export type GeoContext = {
  country: string;
  currency: string;
  rates: GeoCurrencyRate[];
  enabledCurrencies: string[];
  fxBuffer: number;
  staleRates?: boolean;
};

const FALLBACK_RATES: Record<string, number> = {
  NGN: 1,
  USD: 1 / 1550,
  GBP: 1 / 1980,
  EUR: 1 / 1700,
  GHS: 1 / 118,
  KES: 1 / 12,
  ZAR: 1 / 85,
};

const SYMBOLS: Record<string, string> = {
  NGN: "₦",
  USD: "$",
  GBP: "£",
  EUR: "€",
  GHS: "GH₵",
  KES: "KSh",
  ZAR: "R",
  CAD: "CA$",
};

const FLAGS: Record<string, string> = {
  NGN: "🇳🇬",
  USD: "🇺🇸",
  GBP: "🇬🇧",
  EUR: "🇪🇺",
  GHS: "🇬🇭",
  KES: "🇰🇪",
  ZAR: "🇿🇦",
  CAD: "🇨🇦",
};

const COUNTRY_TO_CURRENCY: Record<string, string> = {
  NG: "NGN",
  GH: "GHS",
  KE: "KES",
  ZA: "ZAR",
  US: "USD",
  CA: "CAD",
  GB: "GBP",
  DE: "EUR",
  FR: "EUR",
  IT: "EUR",
  ES: "EUR",
  NL: "EUR",
  BE: "EUR",
  AT: "EUR",
  PT: "EUR",
  IE: "EUR",
  FI: "EUR",
  GR: "EUR",
  LU: "EUR",
  SK: "EUR",
  SI: "EUR",
  CY: "EUR",
  MT: "EUR",
  EE: "EUR",
  LV: "EUR",
  LT: "EUR",
  HR: "EUR",
};

@Injectable()
export class GeoCurrencyService implements OnModuleInit {
  private readonly logger = new Logger(GeoCurrencyService.name);

  constructor(
    @InjectModel(FxRate.name)
    private readonly fxModel: Model<FxRateDocument>,
    @InjectModel(CurrencyConfig.name)
    private readonly configModel: Model<CurrencyConfigDocument>,
    @InjectQueue(QUEUE_NAMES.FX)
    private readonly fxQueue: Queue,
  ) {}

  /** Schedule the four-hour repeatable FX refresh exactly once. */
  async onModuleInit(): Promise<void> {
    const q = this.fxQueue as unknown as {
      upsertJobScheduler?: (
        id: string,
        opts: { every: number },
        template: { name: string; data: Record<string, unknown> },
      ) => Promise<unknown>;
    };
    const every = 4 * 60 * 60_000;
    if (typeof q.upsertJobScheduler === "function") {
      await q
        .upsertJobScheduler(
          REFRESH_FX_JOB_NAME,
          { every },
          { name: REFRESH_FX_JOB_NAME, data: {} },
        )
        .catch(() => undefined);
    } else {
      await this.fxQueue
        .add(
          REFRESH_FX_JOB_NAME,
          {},
          { jobId: `${REFRESH_FX_JOB_NAME}:every4h` },
        )
        .catch(() => undefined);
    }
    await this.refreshRates().catch(() => undefined);
  }

  /** Public one-call storefront context (v1 GeoContextDto shape). */
  async getGeoContext(ip: string, headerCountry?: string): Promise<GeoContext> {
    const country = this.detectCountry(ip, headerCountry);
    const config = await this.getConfig();
    const rates = await this.getRates();
    const staleRates = await this.hasStaleRates(
      config.staleRateThresholdMinutes,
    );

    const currency =
      config.countryOverrides?.[country] ??
      COUNTRY_TO_CURRENCY[country] ??
      "USD";

    const context: GeoContext = {
      country,
      currency,
      rates,
      enabledCurrencies: config.enabledCurrencies?.length
        ? config.enabledCurrencies
        : [...SUPPORTED_CURRENCIES],
      fxBuffer: config.fxBuffer ?? 2,
    };
    if (staleRates) context.staleRates = true;
    return context;
  }

  /** All supported rates with persisted values overriding hardcoded fallbacks. */
  async getRates(): Promise<GeoCurrencyRate[]> {
    const stored = await this.fxModel.find().lean<FxRateDocument[]>();
    const map = new Map(stored.map((r) => [r.currency, r.rate]));
    return SUPPORTED_CURRENCIES.map((code) => ({
      currency: code,
      rate: map.get(code) ?? FALLBACK_RATES[code] ?? 1,
      symbol: SYMBOLS[code] ?? code,
      flag: FLAGS[code] ?? "🏳",
    }));
  }

  /** Legacy v1 endpoint: currency for the caller's IP. */
  async detectCurrency(ip: string, headerCountry?: string): Promise<string> {
    const country = this.detectCountry(ip, headerCountry);
    const config = await this.getConfig();
    return (
      config.countryOverrides?.[country] ??
      COUNTRY_TO_CURRENCY[country] ??
      "USD"
    );
  }

  async getConfig(): Promise<CurrencyConfigDocument> {
    let doc = await this.configModel.findOne({ configKey: "global" }).exec();
    if (!doc) {
      doc = await this.configModel.create({ configKey: "global" });
    }
    return doc;
  }

  async updateConfig(
    patch: Partial<CurrencyConfig>,
  ): Promise<CurrencyConfigDocument> {
    await this.configModel.updateOne(
      { configKey: "global" },
      { $set: patch },
      { upsert: true },
    );
    return this.getConfig();
  }

  /** Pull fresh NGN-base rates and upsert one FxRate row per currency. */
  async refreshRates(): Promise<{ updated: number }> {
    const now = new Date();
    const rates: Record<string, number> = {};
    try {
      // open.er-api.com — free, no key, no registration required.
      // Returns rates relative to NGN as the base currency.
      const res = await fetch("https://open.er-api.com/v6/latest/NGN");
      if (res.ok) {
        const data = (await res.json()) as {
          result?: string;
          rates?: Record<string, number>;
        };
        if (data.result === "success" && data.rates) {
          Object.assign(rates, data.rates);
        }
      }
    } catch (err) {
      this.logger.warn(
        `FX refresh failed, keeping stored rates: ${(err as Error).message}`,
      );
    }

    const ops = SUPPORTED_CURRENCIES.map((code) => ({
      updateOne: {
        filter: { currency: code },
        update: {
          $set: {
            currency: code,
            rate:
              code === "NGN" ? 1 : (rates[code] ?? FALLBACK_RATES[code] ?? 1),
            refreshedAt: now,
            source: code === "NGN" ? "base" : "open.er-api.com",
          },
        },
        upsert: true,
      },
    }));

    await this.fxModel.bulkWrite(ops);
    return { updated: ops.length };
  }

  private async hasStaleRates(thresholdMinutes: number): Promise<boolean> {
    const cutoff = new Date(Date.now() - thresholdMinutes * 60_000);
    const stale = await this.fxModel
      .findOne({ refreshedAt: { $lt: cutoff } })
      .select("_id")
      .lean()
      .exec();
    return Boolean(stale);
  }

  /** Header country first, then geoip-lite, then NG default. */
  private detectCountry(ip: string, headerCountry?: string): string {
    if (headerCountry && /^[A-Za-z]{2}$/.test(headerCountry)) {
      return headerCountry.toUpperCase();
    }
    if (
      !ip ||
      ip === "127.0.0.1" ||
      ip === "::1" ||
      ip === "::ffff:127.0.0.1"
    ) {
      return "NG";
    }
    const first = ip.split(",")[0]?.trim() ?? "";
    const geo = geoip.lookup(first);
    return geo?.country ?? "NG";
  }
}
