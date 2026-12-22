import { Injectable, NestMiddleware } from "@nestjs/common";
import { Request, Response, NextFunction } from "express";
import { AppLoggerService } from "../logging/logger.service";
import { requestContextStorage } from "../logging/request-id.middleware";

const SLOW_REQUEST_THRESHOLD_MS = 500;

/**
 * SlowRequestMiddleware – logs a Pino warn for any request that takes
 * longer than 500 ms to complete (Requirement 52.1–52.4).
 *
 * Uses res.on('finish') so it never delays the HTTP response.
 */
@Injectable()
export class SlowRequestMiddleware implements NestMiddleware {
  constructor(private readonly logger: AppLoggerService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const start = Date.now();

    res.on("finish", () => {
      const durationMs = Date.now() - start;
      if (durationMs > SLOW_REQUEST_THRESHOLD_MS) {
        const store = requestContextStorage.getStore();
        this.logger.warn(
          JSON.stringify({
            label: "slow_request",
            requestId: store?.requestId,
            method: req.method,
            url: req.originalUrl,
            statusCode: res.statusCode,
            durationMs,
          }),
        );
      }
    });

    next();
  }
}
