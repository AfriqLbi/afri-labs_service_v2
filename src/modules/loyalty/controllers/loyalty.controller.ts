import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  MethodNotAllowedException,
  Param,
  Patch,
  Post,
} from "@nestjs/common";
import { LoyaltyService } from "../services/loyalty.service";
import { ReferralService } from "../services/referral.service";
import { EarnRulesService } from "../services/earn-rules.service";
import { RedeemPointsDto } from "../dto/redeem-points.dto";
import { CreateEarnRuleDto } from "../dto/create-earn-rule.dto";
import { CurrentUser } from "../../../core/scope/current-user.decorator";
import { ScopeContext } from "../../../shared/types/scope-context.types";

/**
 * LoyaltyController + referral routes.
 * DELETE returns HTTP 405 (Requirement 57.3).
 */
@Controller("api/v1/loyalty")
export class LoyaltyController {
  constructor(
    private readonly loyaltyService: LoyaltyService,
    private readonly referralService: ReferralService,
    private readonly earnRulesService: EarnRulesService,
  ) {}

  @Get("accounts/me")
  getOwnAccount(@CurrentUser() ctx: ScopeContext) {
    return this.loyaltyService.getAccountByCustomer(ctx.userId);
  }

  @Get("accounts/:customerId")
  getAccount(@Param("customerId") customerId: string) {
    return this.loyaltyService.getAccountByCustomer(customerId);
  }

  @Post("redeem")
  @HttpCode(HttpStatus.OK)
  redeem(@Body() dto: RedeemPointsDto, @CurrentUser() ctx: ScopeContext) {
    return this.loyaltyService.redeemPoints(
      ctx.userId,
      dto.storeId ?? null,
      dto.countryId ?? null,
      dto.points,
      dto.redemptionRateMinorUnits,
    );
  }

  @Post("earn-rules")
  @HttpCode(HttpStatus.CREATED)
  createEarnRule(@Body() dto: CreateEarnRuleDto) {
    return this.earnRulesService.create(dto);
  }

  @Get("earn-rules")
  listEarnRules() {
    return this.earnRulesService.findAll();
  }

  @Patch("earn-rules/:id")
  updateEarnRule(@Param("id") id: string, @Body() dto: CreateEarnRuleDto) {
    return this.earnRulesService.update(id, dto);
  }

  @Post("referral-codes")
  @HttpCode(HttpStatus.CREATED)
  generateReferralCode(@CurrentUser() ctx: ScopeContext) {
    return this.referralService.generateCode(ctx.userId);
  }

  @Get("referral-codes/me")
  listOwnReferralCodes(@CurrentUser() ctx: ScopeContext) {
    return this.referralService.listOwnCodes(ctx.userId);
  }

  @Delete(":any")
  methodNotAllowed(): never {
    throw new MethodNotAllowedException("Hard delete is not supported");
  }
}
