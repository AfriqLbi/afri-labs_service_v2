import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { AppLoggerService } from "./core/logging/logger.service";

/**
 * Worker entrypoint for the Render `labi-worker` background service.
 *
 * Boots AppModule as an application context — no HTTP listener — so only the
 * BullMQ queue processors (payments webhook processing, reservation release,
 * campaign send, production jobs) and their backing Mongo/Redis connections
 * run here. Web routes stay exclusive to the `labi-api` web service, which
 * avoids a second listener competing for PORT inside a Render worker.
 *
 * Start with: npm run start:worker   (node dist/src/worker)
 */
async function bootstrapWorker() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    bufferLogs: true,
  });

  const logger = app.get(AppLoggerService);
  app.useLogger(logger);

  // Drain Mongo/Redis connections on Render's stop signal before exit.
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      void app.close().finally(() => process.exit(0));
    });
  }

  logger.log("Worker started — BullMQ processors online");

  // Keep the process alive; termination is driven by the signal handlers
  // above, which close every provider (Mongo connections, BullMQ workers)
  // via app.close() before exiting.
  await new Promise<void>(() => {});
}

bootstrapWorker().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error("Worker failed to start", err);
  process.exit(1);
});
