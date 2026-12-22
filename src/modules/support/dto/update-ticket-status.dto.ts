import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";

import { SUPPORT_TICKET_STATUS_VALUES } from "../schemas/support-ticket.schema";

/**
 * UpdateTicketStatusDto — PATCH /api/v1/support-tickets/:id payload
 * (Task 16.2 / Requirements 11.4, 11.5).
 *
 * `resolvedAt` / `closedAt` are stamped by the service, never by callers.
 */
export class UpdateTicketStatusDto {
  @IsIn(SUPPORT_TICKET_STATUS_VALUES as unknown as string[])
  status!: "open" | "in_progress" | "resolved" | "closed";

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  staffNotes?: string | null;
}
