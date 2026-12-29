import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Schema as MongooseSchema, Types } from "mongoose";

export type CurrencyConfigDocument = CurrencyConfig & Document;

export class RoundingRule {
  decimals!: number;
  mode!: "round" | "ceil" | "floor";
}

const DEFAULT_ROUNDING: Record<string, RoundingRule> = {
  NGN: { decimals: 0, mode: "ceil" },
  USD: { decimals: 2, mode: "ceil" },
  GBP: { decimals: 2, mode: "ceil" },
  EUR: { decimals: 2, mode: "ceil" },
  CAD: { decimals: 2, mode: "ceil" },
  GHS: { decimals: 0, mode: "ceil" },
  KES: { decimals: 0, mode: "ceil" },
  ZAR: { decimals: 0, mode: "ceil" },
};

/** Singleton document; configKey is always "global". */
@Schema({ timestamps: true, collection: "currency_configs" })
export class CurrencyConfig {
  @Prop({ required: true, unique: true, default: "global" })
  configKey!: string;

  @Prop({
    type: [String],
    default: ["NGN", "USD", "GBP", "EUR", "GHS", "KES", "ZAR"],
  })
  enabledCurrencies!: string[];

  /** ISO-3166 alpha-2 → ISO-4217 overrides. */
  @Prop({ type: MongooseSchema.Types.Mixed, default: {} })
  countryOverrides!: Record<string, string>;

  /** Volatility spread percent added to converted foreign amounts. */
  @Prop({ type: Number, default: 2, min: 0, max: 20 })
  fxBuffer!: number;

  @Prop({ type: MongooseSchema.Types.Mixed, default: DEFAULT_ROUNDING })
  roundingRules!: Record<string, RoundingRule>;

  @Prop({ type: Number, default: 240, min: 1 })
  staleRateThresholdMinutes!: number;

  createdAt!: Date;
  updatedAt!: Date;
}

export const CurrencyConfigSchema =
  SchemaFactory.createForClass(CurrencyConfig);
void Types;
