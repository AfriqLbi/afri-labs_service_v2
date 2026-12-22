import {
  Controller,
  Get,
  Param,
  UseGuards,
} from '@nestjs/common';

import { PaymentsService } from './payments.service';
import { CurrentUser } from '../../core/scope/current-user.decorator';
import { ScopeContext } from '../../shared/types/scope-context.types';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ScopeGuard } from '../../core/scope/scope.guard';

/**
 * PaymentsStatusController — read-only gateway status lookup (Task 23.5).
 *
 * Route (global prefix adds /api/v1):
 *   GET /api/v1/payments/:reference/status
 *
 * The route requires an authenticated caller (JwtAuthGuard → ScopeGuard →
 * RolesGuard chain, matching OrdersController conventions). Access control
 * — order owner or in-scope staff — is enforced inside
 * PaymentsService.getPaymentStatus(), which performs only a provider
 * `verify()` read and never mutates the Payment document.
 *
 * Validates: Requirements 31.1, 31.2, 31.3
 */
@Controller('payments')
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class PaymentsStatusController {
  constructor(private readonly paymentsService: PaymentsService) {}

  /**
   * GET /api/v1/payments/:reference/status — current gateway status for a
   * payment reference (Requirement 31.3). Response merges the provider
   * VerifyResult with the locally persisted `paymentStatus` snapshot.
   */
  @Get(':reference/status')
  async getStatus(
    @Param('reference') reference: string,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.paymentsService.getPaymentStatus(reference, ctx);
  }
}
