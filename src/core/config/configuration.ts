import * as Joi from "joi";

export const validationSchema = Joi.object({
  DATABASE_URL: Joi.string().required(),
  REDIS_URL: Joi.string().required(),
  JWT_SECRET: Joi.string().min(32).required(),
  JWT_REFRESH_SECRET: Joi.string().min(32).required(),
  CLOUDINARY_CLOUD_NAME: Joi.string().required(),
  CLOUDINARY_API_KEY: Joi.string().required(),
  CLOUDINARY_API_SECRET: Joi.string().required(),
  RESEND_API_KEY: Joi.string().required(),
  RESEND_WEBHOOK_SECRET: Joi.string().required(),
  RESEND_TRANSACTIONAL_FROM: Joi.string().email().required(),
  RESEND_MARKETING_FROM: Joi.string().email().required(),
  PAYSTACK_SECRET_KEY: Joi.string().required(),
  PAYSTACK_WEBHOOK_SECRET: Joi.string().required(),
  FLUTTERWAVE_SECRET_KEY: Joi.string().required(),
  FLUTTERWAVE_WEBHOOK_SECRET: Joi.string().required(),
  STRIPE_SECRET_KEY: Joi.string().required(),
  STRIPE_WEBHOOK_SECRET: Joi.string().required(),
  STRIPE_ENABLED: Joi.string().valid("true", "false").default("false"),
  APP_ENV: Joi.string()
    .valid("development", "staging", "production")
    .default("development"),
  PORT: Joi.number().default(3000),
  CORS_ORIGIN: Joi.string().default("http://localhost:3001"),
  FRONTEND_URL: Joi.string().uri().required(),
});

export interface AppConfig {
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  jwtRefreshSecret: string;
  cloudinary: {
    cloudName: string;
    apiKey: string;
    apiSecret: string;
  };
  resend: {
    apiKey: string;
    webhookSecret: string;
    transactionalFrom: string;
    marketingFrom: string;
  };
  paystack: {
    secretKey: string;
    webhookSecret: string;
  };
  flutterwave: {
    secretKey: string;
    webhookSecret: string;
  };
  stripe: {
    secretKey: string;
    webhookSecret: string;
  };
  stripeEnabled: boolean;
  appEnv: string;
  port: number;
  corsOrigin: string;
  frontendUrl: string;
}

export const configuration = (): AppConfig => ({
  databaseUrl: process.env["DATABASE_URL"] as string,
  redisUrl: process.env["REDIS_URL"] as string,
  jwtSecret: process.env["JWT_SECRET"] as string,
  jwtRefreshSecret: process.env["JWT_REFRESH_SECRET"] as string,
  cloudinary: {
    cloudName: process.env["CLOUDINARY_CLOUD_NAME"] as string,
    apiKey: process.env["CLOUDINARY_API_KEY"] as string,
    apiSecret: process.env["CLOUDINARY_API_SECRET"] as string,
  },
  resend: {
    apiKey: process.env["RESEND_API_KEY"] as string,
    webhookSecret: process.env["RESEND_WEBHOOK_SECRET"] as string,
    transactionalFrom: process.env["RESEND_TRANSACTIONAL_FROM"] as string,
    marketingFrom: process.env["RESEND_MARKETING_FROM"] as string,
  },
  paystack: {
    secretKey: process.env["PAYSTACK_SECRET_KEY"] as string,
    webhookSecret: process.env["PAYSTACK_WEBHOOK_SECRET"] as string,
  },
  flutterwave: {
    secretKey: process.env["FLUTTERWAVE_SECRET_KEY"] as string,
    webhookSecret: process.env["FLUTTERWAVE_WEBHOOK_SECRET"] as string,
  },
  stripe: {
    secretKey: process.env["STRIPE_SECRET_KEY"] as string,
    webhookSecret: process.env["STRIPE_WEBHOOK_SECRET"] as string,
  },
  stripeEnabled: (process.env["STRIPE_ENABLED"] ?? "false") === "true",
  appEnv: process.env["APP_ENV"] ?? "development",
  port: parseInt(process.env["PORT"] ?? "3000", 10),
  corsOrigin: process.env["CORS_ORIGIN"] ?? "http://localhost:3001",
  frontendUrl: process.env["FRONTEND_URL"] as string,
});
