import { NestFactory } from "@nestjs/core";
import { ValidationPipe } from "@nestjs/common";
import { AppModule } from "./app.module";
import { AppLoggerService } from "./core/logging/logger.service";
import { HttpExceptionFilter } from "./core/errors/http-exception.filter";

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
  app.setGlobalPrefix("api/v1");
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      errorHttpStatusCode: 400,
    }),
  );
  await app.listen(process.env["PORT"] ?? 3000);
}
bootstrap();
