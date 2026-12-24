import { NestFactory } from "@nestjs/core";
import { ValidationPipe } from "@nestjs/common";
import { SwaggerModule, DocumentBuilder } from "@nestjs/swagger";
import { AppModule } from "./app.module";
import { AppLoggerService } from "./core/logging/logger.service";
import { HttpExceptionFilter } from "./core/errors/http-exception.filter";

/**
 * CORS origins come from the comma-separated CORS_ORIGIN env var, e.g.
 *   CORS_ORIGIN=https://labiafrica.com,https://admin.labiafrica.com
 * Credentials are enabled because the storefront authenticates with
 * httpOnly cookies sent cross-subdomain (labiafrica.com → api.labiafrica.com).
 */
function corsOrigins(): string[] {
  const raw = process.env["CORS_ORIGIN"] ?? "";
  return raw
    .split(",")
    .map((o) => o.trim())
    .filter((o) => o.length > 0);
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    bufferLogs: true,
    // Capture the raw request body Buffer on req.rawBody so payment webhook
    // endpoints can HMAC-verify the exact bytes the gateway signed
    // (Requirements 30.1–30.3).
    rawBody: true,
  });
  const logger = app.get(AppLoggerService);
  app.useLogger(logger);

  // Health probes stay unprefixed so Render / uptime monitors hit /health
  // and /health/ready directly; every business route keeps /api/v1.
  app.setGlobalPrefix("api/v1", {
    exclude: ["health", "health/ready"],
  });

  // Cross-origin cookies for the storefront (see corsOrigins above).
  const origins = corsOrigins();
  app.enableCors({
    origin: origins.length > 0 ? origins : true,
    credentials: true,
  });

  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      errorHttpStatusCode: 400,
    }),
  );

  // ── Swagger / OpenAPI ──────────────────────────────────────────────────
  const swaggerConfig = new DocumentBuilder()
    .setTitle("Labi API")
    .setDescription(
      "Labi backend-v2 REST API — all endpoints, auth, and models.",
    )
    .setVersion("2.0")
    .addBearerAuth(
      { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      "access-token",
    )
    .addServer("/")
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup("docs", app, document, {
    swaggerOptions: { persistAuthorization: true },
  });

  // Flush pino buffers and close Mongo/Redis connections on SIGTERM/SIGINT so
  // Render deploys drain cleanly instead of dropping in-flight requests.
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      void app.close().finally(() => process.exit(0));
    });
  }

  await app.listen(process.env["PORT"] ?? 3000);
}
bootstrap();
