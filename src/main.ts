import "reflect-metadata";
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
    exclude: ["health", "health/ready", "docs", "docs/(.*)"],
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
    .setTitle("Labi Africa API")
    .setDescription(
      [
        "## Labi Africa backend-v2 REST API",
        "",
        "### Authentication",
        "Most endpoints require a Bearer JWT obtained from `POST /api/v1/auth/login`.",
        "Click **Authorize** and paste your access token to unlock protected routes.",
        "",
        "### Currency amounts",
        "All monetary values (prices, fees, totals) are **integers in minor currency units** ",
        "(kobo for NGN, cents for USD/GBP, pesewas for GHS, etc.).",
        "Divide by 100 to display to customers.",
        "",
        "### Multi-country / multi-store",
        "Every resource that belongs to a store is scoped by `storeId`. Staff roles are ",
        "limited to their assigned stores; `super_admin` bypasses scope checks.",
      ].join("\n"),
    )
    .setVersion("2.0")
    .addBearerAuth(
      {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description:
          "Paste the access token returned by POST /api/v1/auth/login",
      },
      "access-token",
    )
    .addServer("https://labi-api.onrender.com", "Production")
    .addServer("http://localhost:3000", "Local development")
    .setContact(
      "Labi Africa",
      "https://labiafrica.com",
      "engineering@labiafrica.com",
    )
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup("docs", app, document, {
    swaggerOptions: {
      persistAuthorization: true,
      tagsSorter: "alpha",
      operationsSorter: "alpha",
      docExpansion: "none",
      filter: true,
      displayRequestDuration: true,
    },
    customSiteTitle: "Labi Africa API Docs",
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
