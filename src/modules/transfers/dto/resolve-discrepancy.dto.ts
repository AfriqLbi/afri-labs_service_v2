import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

/**
 * Resolution actions available to a super_admin when a Transfer has
 * `status = discrepancy` (Requirement 1.5):
 *
 * - `accept`   — Accept the discrepancy; transition to `closed`.
 * - `write_off` — Record missing units as a `loss` StockMovement on the
 *                 source store; transition to `lost`.
 */
export const DISCREPANCY_RESOLUTION_VALUES = ["accept", "write_off"] as const;

export type DiscrepancyResolution =
  (typeof DISCREPANCY_RESOLUTION_VALUES)[number];

/**
 * ResolveDiscrepancyDto — PATCH /api/v1/transfers/:id/resolve-discrepancy
 * payload (design.md § TransfersModule / Requirement 1.5).
 *
 * Only a `super_admin` may submit this payload. The service:
 *   - For `accept`: transitions to `closed`.
 *   - For `write_off`: writes a `loss` StockMovement for the variance units
 *     on the source store and transitions to `lost`.
 */
export class ResolveDiscrepancyDto {
  @IsIn(DISCREPANCY_RESOLUTION_VALUES as unknown as string[])
  resolution!: DiscrepancyResolution;

  @IsString()
  @MaxLength(2000)
  @IsOptional()
  notes?: string | null;
}
