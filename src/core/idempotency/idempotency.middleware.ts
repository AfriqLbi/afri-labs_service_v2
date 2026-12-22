import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { IdempotencyService } from './idempotency.service';

const IDEMPOTENT_METHODS = new Set(['POST', 'PUT', 'PATCH']);

@Injectable()
export class IdempotencyMiddleware implements NestMiddleware {
  constructor(private readonly idempotencyService: IdempotencyService) {}

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    const key = req.headers['idempotency-key'] as string | undefined;

    if (!key || !IDEMPOTENT_METHODS.has(req.method)) {
      next();
      return;
    }

    const existing = await this.idempotencyService.findByKey(key);

    if (existing) {
      if (existing.statusCode === 0) {
        // in-flight
        res.status(409).json({
          code: 'IDEMPOTENCY_CONFLICT',
          message: 'A request with this Idempotency-Key is already in progress',
          details: [],
          requestId: res.getHeader('X-Request-Id') ?? 'unknown',
        });
        return;
      }
      // completed — replay stored response
      res.status(existing.statusCode).json(existing.body);
      return;
    }

    await this.idempotencyService.markInFlight(key);

    // Intercept the response to persist it
    const originalJson = res.json.bind(res);
    res.json = (body: unknown) => {
      void this.idempotencyService.complete(
        key,
        res.statusCode,
        body as Record<string, unknown>,
      );
      return originalJson(body);
    };

    next();
  }
}
