import { Controller, Get, Param, UseGuards } from "@nestjs/common";

import { PaymentsService } from "./payments.service";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { RolesGuard } from "../auth/guards/roles.guard";
import { ScopeGuard } from "../../core/scope/scope.guard";
import { Public } from "../../shared/decorators/public.decorator";

/**
 * PaymentsStatusController — read-only gateway status lookup (Task 23.5).
 *
 * Route (global prefix adds /api/v1):
 *   GET /api/v1/payments/:reference/status
 *
 * The status endpoint is public so the storefront confirm page can poll
 * after a gateway redirect without requiring a bearer token (guest checkout
 * customers have no session at that point). The payment reference itself
 * acts as the unguessable access credential for this read-only route.
 * Authenticated callers still have their scope checked inside the service.
 *
 * Validates: Requirements 31.1, 31.2, 31.3
 */
@Controller("payments")
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class PaymentsStatusController {
  constructor(private readonly paymentsService: PaymentsService) {}

  /**
   * GET /api/v1/payments/:reference/status — current gateway status for a
   * payment reference (Requirement 31.3). Response merges the provider
   * VerifyResult with the locally persisted `paymentStatus` snapshot.
   *
   * Public: the payment reference is an unguessable string; guest
   * customers are redirected back from the gateway with it in the URL.
   */
  @Public()
  @Get(":reference/status")
  async getStatus(
    @Param("reference") reference: string,
    @CurrentUser() ctx: ScopeContext | null,
  ) {
    return this.paymentsService.getPaymentStatus(reference, ctx);
  }
}
