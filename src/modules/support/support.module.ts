import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";

import {
  SupportTicket,
  SupportTicketSchema,
} from "./schemas/support-ticket.schema";
import { SupportService } from "./support.service";
import { SupportController } from "./support.controller";

/**
 * SupportModule
 *
 * Owns the `support_tickets` MongoDB collection.
 *
 * Phase 2 responsibilities (design.md § SupportModule):
 *   - SupportTicket lifecycle: open → in_progress → resolved → closed,
 *     with closed-state finality (Requirements 11.1–11.5)
 *   - `support_ticket_created` audit job on creation (Task 18.1)
 *   - Scope-guarded reads: customers see only their own tickets; staff see
 *     tickets within their store scope (Requirement 11.6)
 *
 * No DELETE endpoints are registered — HTTP 405 on any DELETE attempt
 * (Requirement 11.7).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SupportTicket.name, schema: SupportTicketSchema },
    ]),
  ],
  controllers: [SupportController],
  providers: [SupportService],
  exports: [SupportService],
})
export class SupportModule {}
