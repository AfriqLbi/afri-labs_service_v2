import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";
import { SHIPMENT_STATUS_VALUES } from "../schemas/shipment.schema";

/**
 * UpdateShipmentStatusDto — PATCH /api/v1/shipments/:id/status payload
 * (Task 10.3 / Requirement 7.3).
 *
 * `status` is the new shipment lifecycle status; the optional event fields
 * describe the status-change event appended to the append-only `events[]`
 * array. `proofOfDelivery` may be supplied when the new status is
 * `delivered`.
 */
export class UpdateShipmentStatusDto {
  @IsIn(SHIPMENT_STATUS_VALUES as unknown as string[])
  status!: (typeof SHIPMENT_STATUS_VALUES)[number];

  @IsString()
  @IsOptional()
  @MaxLength(500)
  eventDescription?: string;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  eventLocation?: string | null;

  @IsString()
  @IsOptional()
  proofOfDelivery?: string | null;
}
