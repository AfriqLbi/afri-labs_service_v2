import {
  IsDateString,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';

/**
 * Request body for `POST /api/v1/shipments` (Requirement 7.1).
 *
 * The `orderId` must reference an Order with `status = packed`; ShipmentService
 * enforces this precondition and throws HTTP 422 ORDER_TRANSITION_INVALID if not
 * (design.md § ShipmentService, Requirement 7.2).
 *
 * All nullable / optional fields default to `null` when omitted.
 */
export class CreateShipmentDto {
  /** The order being shipped — must be in `packed` status. */
  @IsMongoId()
  orderId!: string;

  /** The delivery method used for this shipment. */
  @IsMongoId()
  deliveryMethodId!: string;

  /** External carrier name (e.g. "DHL", "GIG Logistics"). Optional for own-rider. */
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  carrier?: string | null;

  /** Carrier-issued tracking number or reference code. */
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  trackingReference?: string | null;

  /** URL the customer can visit to track the shipment on the carrier's site. */
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  trackingUrl?: string | null;

  /** Expected delivery date provided by the carrier. ISO 8601 string. */
  @IsDateString()
  @IsOptional()
  estimatedDeliveryDate?: string | null;
}
