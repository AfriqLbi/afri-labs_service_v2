import { IsMongoId } from "class-validator";

/**
 * AssignTicketDto — PATCH /api/v1/support-tickets/:id/assign payload
 * (Task 16.2 / Requirement 11.3).
 */
export class AssignTicketDto {
  @IsMongoId()
  staffId!: string;
}
