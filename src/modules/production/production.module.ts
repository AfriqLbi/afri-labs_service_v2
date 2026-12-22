import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { BullModule } from "@nestjs/bullmq";

import {
  ProductionJob,
  ProductionJobSchema,
} from "./schemas/production-job.schema";
import { Order, OrderSchema } from "../orders/schemas/order.schema";
import {
  CustomRequest,
  CustomRequestSchema,
} from "../custom-requests/schemas/custom-request.schema";
import { ProductionService } from "./production.service";
import { ProductionController } from "./production.controller";
import { CreateProductionJobProcessor } from "./processors/create-production-job.processor";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

/**
 * ProductionModule
 *
 * Owns the `production_jobs` MongoDB collection.
 *
 * Phase 2 responsibilities (design.md § ProductionModule):
 *   - ProductionJob CRUD and state transitions (Requirements 5.1–5.7)
 *   - Order status transitions via OrderStateMachine:
 *       confirmed → in_production  (on job creation, Requirement 5.3)
 *       in_production → ready      (on QC pass, Requirement 5.5)
 *   - CustomRequest status transition:
 *       quote_accepted → in_production (on job creation, design.md state machine)
 *   - `production_started` notification on job creation (Requirement 12.4)
 *   - `production_job_created` audit job on job creation (Task 18.1)
 *   - `create_production_job` BullMQ job consumption on the `production`
 *     queue (Task 8.3 / Requirement 5.2)
 *
 * Order and CustomRequest schemas are registered read-only here so
 * ProductionService can load and transition those documents without importing
 * OrdersModule / CustomRequestsModule (which would create circular module
 * dependencies through PaymentsModule).
 *
 * No DELETE endpoints are registered — HTTP 405 on any DELETE attempt
 * (Requirement 5.7).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ProductionJob.name, schema: ProductionJobSchema },
      // Read-only cross-module token for Order transitions in ProductionService.
      { name: Order.name, schema: OrderSchema },
      // Read-only cross-module token for the quote_accepted → in_production
      // CustomRequest transition applied on job creation.
      { name: CustomRequest.name, schema: CustomRequestSchema },
    ]),
    // `notifications` queue token for the `production_started` notification
    // enqueue in ProductionService (Requirement 12.4). The queue's processor
    // lives in NotificationsModule.
    BullModule.registerQueue({ name: QUEUE_NAMES.NOTIFICATIONS }),
    // `production` queue token consumed by CreateProductionJobProcessor
    // (Task 8.3 / Requirement 5.2).
    BullModule.registerQueue({ name: QUEUE_NAMES.PRODUCTION }),
  ],
  controllers: [ProductionController],
  providers: [ProductionService, CreateProductionJobProcessor],
  exports: [ProductionService],
})
export class ProductionModule {}
