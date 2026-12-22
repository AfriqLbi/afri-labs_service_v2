import { IsInt, IsOptional, IsString, Min } from 'class-validator';

/**
 * DTO for POST /api/v1/payments/:id/refund (Task 24.2).
 *
 * `amountMinorUnits` must be a non-negative integer (minor currency units).
 * `reason` is optional and stored on the refund sub-document.
 *
 * Validates: Requirements 33.2, 37.1
 */
export class RefundPaymentDto {
  /**
   * Amount to refund in minor currency units (e.g. kobo for NGN, cents for
   * USD).  Must be a non-negative integer.
   */
  @IsInt({ message: 'amountMinorUnits must be an integer' })
  @Min(0, { message: 'amountMinorUnits must be a non-negative integer' })
  amountMinorUnits!: number;

  /** Optional human-readable reason stored on the refund sub-document. */
  @IsOptional()
  @IsString()
  reason?: string;
}
