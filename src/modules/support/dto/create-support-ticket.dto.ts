import {
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import { SUPPORT_TICKET_CHANNEL_VALUES } from "../schemas/support-ticket.schema";

/**
 * CreateSupportTicketDto — POST /api/v1/support-tickets payload
 * (Task 16.2 / Requirement 11.1).
 *
 * `subject` is capped at 200 characters (Requirement 11.1). `orderId` is
 * optional — tickets may exist without an order link.
 */
export class CreateSupportTicketDto {
  @IsMongoId()
  storeId!: string;

  @IsMongoId()
  countryId!: string;

  @IsMongoId()
  @IsOptional()
  customerId?: string | null;

  @IsMongoId()
  @IsOptional()
  orderId?: string | null;

  @IsString()
  @MaxLength(200)
  subject!: string;

  @IsString()
  @MaxLength(5000)
  description!: string;

  @IsIn(SUPPORT_TICKET_CHANNEL_VALUES as unknown as string[])
  channel!: "email" | "whatsapp" | "web";
}
