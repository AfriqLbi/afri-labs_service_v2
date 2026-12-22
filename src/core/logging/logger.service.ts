import { Injectable, LoggerService as NestLoggerService, Scope } from '@nestjs/common';
import pino, { Logger } from 'pino';
import { requestContextStorage } from './request-id.middleware';

@Injectable({ scope: Scope.DEFAULT })
export class AppLoggerService implements NestLoggerService {
  private readonly logger: Logger;

  constructor() {
    this.logger = pino({
      level: process.env['LOG_LEVEL'] ?? 'info',
      formatters: {
        level: (label) => ({ level: label }),
      },
      timestamp: pino.stdTimeFunctions.isoTime,
      mixin: () => {
        const store = requestContextStorage.getStore();
        return store ? { requestId: store.requestId } : {};
      },
    });
  }

  log(message: string, context?: string): void {
    this.logger.info({ context }, message);
  }

  error(message: string, trace?: string, context?: string): void {
    this.logger.error({ context, trace }, message);
  }

  warn(message: string, context?: string): void {
    this.logger.warn({ context }, message);
  }

  debug(message: string, context?: string): void {
    this.logger.debug({ context }, message);
  }

  verbose(message: string, context?: string): void {
    this.logger.trace({ context }, message);
  }
}
