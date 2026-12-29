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
  Query,
} from "@nestjs/common";
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiQuery,
} from "@nestjs/swagger";
import { CouponsService } from "./coupons.service";
import { CreateCouponDto } from "./dto/create-coupon.dto";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { Public } from "../../shared/decorators/public.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";

/**
 * CouponsController
 *
 * Routes:
 *   POST   /coupons                    — country_manager, super_admin
 *   GET    /coupons?companyId=         — country_manager, super_admin
 *   PATCH  /coupons/:id                — country_manager, super_admin
 *   DELETE /coupons/:id                — HTTP 405
 */
@ApiTags("Coupons")
@Controller("coupons")
export class CouponsController {
  constructor(private readonly couponsService: CouponsService) {}

  @Post()
  @Roles("super_admin", "country_manager")
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Create a coupon code" })
  @ApiCreatedResponse({ description: "Coupon created" })
  create(@Body() dto: CreateCouponDto, @CurrentUser() ctx: ScopeContext) {
    return this.couponsService.create(dto, ctx);
  }

  @Get()
  @Roles("super_admin", "country_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "List coupons for a company" })
  @ApiOkResponse({ description: "List of coupons" })
  @ApiQuery({ name: "companyId", required: true })
  findAll(@Query("companyId") companyId: string) {
    return this.couponsService.findAll(companyId);
  }

  @Patch(":id")
  @Roles("super_admin", "country_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Update a coupon" })
  update(@Param("id") id: string, @Body() dto: Partial<CreateCouponDto>) {
    return this.couponsService.update(id, dto);
  }

  @Delete(":id")
  @ApiOperation({ summary: "Not allowed — set isActive=false to deactivate" })
  deleteNotAllowed(): never {
    throw new MethodNotAllowedException(
      "Coupons cannot be deleted; set isActive to false instead",
    );
  }
}

/**
 * V1-compatible promotions endpoint used by the storefront.
 *   POST /api/v1/promotions/validate
 *   Body: { code, companyId, subtotal, countryId?, storeId?, customerId? }
 *   Response: { valid: true, discountMinorUnits, isFreeDelivery }
 *            | { valid: false, message }
 */
@ApiTags("Promotions")
@Controller("promotions")
export class PromotionsCompatController {
  constructor(private readonly couponsService: CouponsService) {}

  @Public()
  @Post("validate")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Validate a promo/coupon code (v1 compat)" })
  async validate(
    @Body()
    body: {
      code: string;
      companyId: string;
      subtotal: number;
      countryId?: string;
      storeId?: string;
      customerId?: string;
      guestEmail?: string;
    },
  ): Promise<{
    valid: boolean;
    discountMinorUnits?: number;
    isFreeDelivery?: boolean;
    message?: string;
  }> {
    try {
      const result = await this.couponsService.validate(
        body.code,
        body.companyId,
        {
          countryId: body.countryId,
          storeId: body.storeId,
          subtotalMinorUnits: body.subtotal,
          customerId: body.customerId,
          guestEmail: body.guestEmail,
        },
      );
      return {
        valid: true,
        discountMinorUnits: result.discountMinorUnits,
        isFreeDelivery: result.isFreeDelivery,
      };
    } catch (err: unknown) {
      const message =
        (err as { response?: { message?: string } })?.response?.message ??
        (err as { message?: string })?.message ??
        "Invalid coupon";
      return { valid: false, message };
    }
  }
}
