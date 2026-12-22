import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';

import { PaymentsService } from './payments.service';
import { RefundPaymentDto } from './dto/refund-payment.dto';
import { CurrentUser } from '../../core/scope/current-user.decorator';
import { Roles } from '../../shared/decorators/roles.decorator';
import { ScopeContext } from '../../shared/types/scope-context.types';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ScopeGuard } from '../../core/scope/scope.guard';

/**
 * PaymentsRefundController — issues a full or partial refund against an
 * existing payment (Task 24.2).
 *
 * Route (global /api/v1 prefix applied by main.ts):
 *   POST /api/v1/payments/:id/refund
 *
 * Access control:
 *   - JwtAuthGuard validates the Bearer token.
 *   - ScopeGuard populates the ScopeContext.
 *   - RolesGuard enforces the @Roles('finance', 'super_admin') restriction
 *     declared at the handler level (Requirement 33.1 / Property 32).
 *
 * The service-level role gate in PaymentsService.refund() is an independent
 * defence-in-depth check that fires even when the guard chain is bypassed
 * (e.g. in unit tests that call the service directly).
 *
 * Validates: Requirements 33.1, 33.2, 33.3, 33.4
 */
@Controller('payments')
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class PaymentsRefundController {
  constructor(private readonly paymentsService: PaymentsService) {}

  /**
   * POST /api/v1/payments/:id/refund
   *
   * Issues a refund for the payment identified by `:id`.
   * Restricted to callers with the `finance` or `super_admin` role.
   *
   * Returns HTTP 201 with the updated Payment document and the provider
   * refund reference on success.
   */
  @Post(':id/refund')
  @Roles('finance', 'super_admin')
  @HttpCode(HttpStatus.CREATED)
  async refund(
    @Param('id') paymentId: string,
    @Body() dto: RefundPaymentDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.paymentsService.refund(
      {
        paymentId,
        amountMinorUnits: dto.amountMinorUnits,
        reason: dto.reason,
      },
      ctx,
    );
  }
}
