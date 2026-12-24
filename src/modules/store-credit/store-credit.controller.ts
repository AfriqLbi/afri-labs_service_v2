import {
  Body,
  Controller,
  Delete,
  Get,
  MethodNotAllowedException,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiQuery,
} from "@nestjs/swagger";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { StoreCreditService } from "./store-credit.service";
import {
  StoreCreditScopeDto,
  CreditStoreCreditDto,
  RedeemStoreCreditDto,
} from "./dto/store-credit.dto";

/**
 * StoreCreditController
 *
 * Routes:
 *   GET  /customers/:customerId/store-credit?storeId=&countryId= — staff balance read
 *   POST /customers/:customerId/store-credit/credit               — manager manual credit
 *   POST /customers/:customerId/store-credit/redeem               — redemption
 *   DELETE (any sub-path)                                        — HTTP 405
 *
 * Balance reads take storeId/countryId from QUERY PARAMS (browser-friendly
 * for GET) and fall back to a JSON body when a caller still sends one.
 */
@ApiTags("Store Credit")
@Controller("customers/:customerId/store-credit")
export class StoreCreditController {
  constructor(private readonly storeCreditService: StoreCreditService) {}

  @Get()
  @Roles(
    "store_staff",
    "store_manager",
    "country_manager",
    "super_admin",
    "finance",
    "tailor",
  )
  @ApiBearerAuth("access-token")
  @ApiOperation({
    summary: "Read a customer's store-credit balance for a store/country",
  })
  @ApiOkResponse({ description: "Balance details" })
  @ApiQuery({ name: "storeId", required: true, description: "Store ObjectId" })
  @ApiQuery({
    name: "countryId",
    required: true,
    description: "Country ObjectId",
  })
  async getBalance(
    @Param("customerId") customerId: string,
    @CurrentUser() ctx: ScopeContext,
    @Query("storeId") queryStoreId?: string,
    @Query("countryId") queryCountryId?: string,
    @Body() body?: Partial<StoreCreditScopeDto>,
  ) {
    const storeId = queryStoreId ?? body?.storeId ?? "";
    const countryId = queryCountryId ?? body?.countryId ?? "";

    if (!storeId || !countryId) {
      throw new MethodNotAllowedException({
        code: "VALIDATION_ERROR",
        message: "storeId and countryId query params are required",
      });
    }

    return this.storeCreditService.getBalance(
      customerId,
      storeId,
      countryId,
      ctx,
    );
  }

  @Post("credit")
  @Roles("store_manager", "country_manager", "super_admin", "finance")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Issue manual store credit" })
  credit(
    @Param("customerId") customerId: string,
    @Body() dto: CreditStoreCreditDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.storeCreditService.manualCredit(customerId, dto, ctx);
  }

  @Post("redeem")
  @Roles("store_manager", "country_manager", "super_admin", "finance")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Redeem store credit against an order" })
  redeem(
    @Param("customerId") customerId: string,
    @Body() dto: RedeemStoreCreditDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.storeCreditService.debitBalance(
      customerId,
      dto.storeId,
      dto.countryId,
      dto.amount,
      dto.reason,
      dto.orderId ?? null,
    );
  }

  @Delete()
  @ApiOperation({ summary: "Not allowed — store credit cannot be deleted" })
  delete(): never {
    throw new MethodNotAllowedException("Store credit cannot be deleted");
  }
}
