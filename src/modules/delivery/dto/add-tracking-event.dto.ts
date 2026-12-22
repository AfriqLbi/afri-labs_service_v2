import { IsDateString, IsOptional, IsString, MaxLength } from "class-validator";

/**
 * AddTrackingEventDto — POST /api/v1/shipments/:id/events payload
 * (Task 10.3 / Requirement 7.4).
 *
 * The event is appended to the shipment's `events[]` array via `$push`;
 * existing events are never replaced or removed (Property 7).
 */
export class AddTrackingEventDto {
  @IsString()
  @MaxLength(100)
  status!: string;

  @IsString()
  @MaxLength(500)
  description!: string;

  @IsDateString()
  timestamp!: string;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  location?: string | null;
}
