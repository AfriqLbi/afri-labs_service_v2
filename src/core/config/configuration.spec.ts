import { validationSchema } from "./configuration";

const VALID_ENV = {
  DATABASE_URL: "mongodb://localhost:27017/labi?replicaSet=rs0",
  REDIS_URL: "redis://localhost:6379",
  JWT_SECRET: "this-is-a-secret-key-that-is-long-enough",
  JWT_REFRESH_SECRET: "this-is-another-secret-key-long-enough",
  CLOUDINARY_CLOUD_NAME: "test-cloud",
  CLOUDINARY_API_KEY: "test-api-key",
  CLOUDINARY_API_SECRET: "test-api-secret",
  RESEND_API_KEY: "re_test_key",
  RESEND_WEBHOOK_SECRET: "resend-webhook-secret",
  RESEND_TRANSACTIONAL_FROM: "orders@mail.labi.ng",
  RESEND_MARKETING_FROM: "hello@mail.labi.ng",
  PAYSTACK_SECRET_KEY: "sk_test_paystack",
  PAYSTACK_WEBHOOK_SECRET: "paystack-webhook-secret",
  FLUTTERWAVE_SECRET_KEY: "FLWSECK_TEST-flutterwave",
  FLUTTERWAVE_WEBHOOK_SECRET: "flutterwave-webhook-secret",
  STRIPE_SECRET_KEY: "sk_test_stripe",
  STRIPE_WEBHOOK_SECRET: "whsec_stripe",
  APP_ENV: "development",
  PORT: 3000,
  CORS_ORIGIN: "http://localhost:3001",
  FRONTEND_URL: "http://localhost:3001",
};

describe("validationSchema (Joi config validation)", () => {
  it("passes with a fully populated valid environment", () => {
    const { error } = validationSchema.validate(VALID_ENV, {
      allowUnknown: true,
      abortEarly: false,
    });
    expect(error).toBeUndefined();
  });

  it("fails when DATABASE_URL is missing", () => {
    const env = { ...VALID_ENV };
    delete (env as Record<string, unknown>)["DATABASE_URL"];
    const { error } = validationSchema.validate(env, {
      allowUnknown: true,
      abortEarly: false,
    });
    expect(error).toBeDefined();
    expect(error?.details.some((d) => d.context?.key === "DATABASE_URL")).toBe(
      true,
    );
  });

  it("fails when JWT_SECRET is shorter than 32 characters", () => {
    const env = { ...VALID_ENV, JWT_SECRET: "short" };
    const { error } = validationSchema.validate(env, {
      allowUnknown: true,
      abortEarly: false,
    });
    expect(error).toBeDefined();
    expect(error?.details.some((d) => d.context?.key === "JWT_SECRET")).toBe(
      true,
    );
  });

  it("fails when APP_ENV is an invalid value", () => {
    const env = { ...VALID_ENV, APP_ENV: "unknown" };
    const { error } = validationSchema.validate(env, {
      allowUnknown: true,
      abortEarly: false,
    });
    expect(error).toBeDefined();
    expect(error?.details.some((d) => d.context?.key === "APP_ENV")).toBe(true);
  });

  it("fails when RESEND_TRANSACTIONAL_FROM is not a valid email", () => {
    const env = { ...VALID_ENV, RESEND_TRANSACTIONAL_FROM: "not-an-email" };
    const { error } = validationSchema.validate(env, {
      allowUnknown: true,
      abortEarly: false,
    });
    expect(error).toBeDefined();
    expect(
      error?.details.some(
        (d) => d.context?.key === "RESEND_TRANSACTIONAL_FROM",
      ),
    ).toBe(true);
  });

  it("fails when FRONTEND_URL is not a valid URI", () => {
    const env = { ...VALID_ENV, FRONTEND_URL: "not-a-url" };
    const { error } = validationSchema.validate(env, {
      allowUnknown: true,
      abortEarly: false,
    });
    expect(error).toBeDefined();
    expect(error?.details.some((d) => d.context?.key === "FRONTEND_URL")).toBe(
      true,
    );
  });

  it("reports all missing required keys at once (abortEarly: false)", () => {
    const minimalEnv = {
      APP_ENV: "development",
    };
    const { error } = validationSchema.validate(minimalEnv, {
      allowUnknown: true,
      abortEarly: false,
    });
    expect(error).toBeDefined();
    // should catch multiple missing keys in one pass
    expect(error?.details.length ?? 0).toBeGreaterThan(1);
  });

  it("applies default value for PORT when not supplied", () => {
    const env = { ...VALID_ENV };
    delete (env as Record<string, unknown>)["PORT"];
    const { value } = validationSchema.validate(env, {
      allowUnknown: true,
      abortEarly: false,
    });
    expect(value.PORT).toBe(3000);
  });

  it("applies default value for APP_ENV when not supplied", () => {
    const env = { ...VALID_ENV };
    delete (env as Record<string, unknown>)["APP_ENV"];
    const { value } = validationSchema.validate(env, {
      allowUnknown: true,
      abortEarly: false,
    });
    expect(value.APP_ENV).toBe("development");
  });
});
