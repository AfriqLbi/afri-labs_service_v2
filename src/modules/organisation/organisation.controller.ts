import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Headers,
  MethodNotAllowedException,
} from "@nestjs/common";
import { OrganisationService } from "./organisation.service";
import { CreateCompanyDto } from "./dto/create-company.dto";
import { CreateCountryDto } from "./dto/create-country.dto";
import { CreateStoreDto } from "./dto/create-store.dto";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { Public } from "../../shared/decorators/public.decorator";

@Controller()
export class OrganisationController {
  constructor(private readonly service: OrganisationService) {}

  // ─── Country Selector ──────────────────────────────────────────────────
  /**
   * GET /api/v1/selector/countries
   * Public endpoint — no JWT required. Returns active countries and their
   * active stores for the company resolved from X-Company-Id header.
   * Requirements: 2.1, 2.2, 2.3, 2.4, 2.5
   */
  @Public()
  @Get("selector/countries")
  getSelectorCountries(@Headers("x-company-id") companyId: string) {
    return this.service.getSelectorData(companyId ?? "");
  }

  // ─── Company ───────────────────────────────────────────────────────────
  @Post("companies")
  @Roles("super_admin")
  createCompany(
    @Body() dto: CreateCompanyDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.createCompany(dto, ctx.userId);
  }

  @Get("companies/:id")
  @Roles("super_admin", "finance")
  getCompany(@Param("id") id: string) {
    return this.service.getCompany(id);
  }

  @Patch("companies/:id")
  @Roles("super_admin")
  updateCompany(
    @Param("id") id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.updateCompany(
      id,
      body as Parameters<OrganisationService["updateCompany"]>[1],
      ctx.userId,
    );
  }

  @Delete("companies/:id")
  deleteCompany(): never {
    throw new MethodNotAllowedException("Companies cannot be deleted");
  }

  // ─── Country ───────────────────────────────────────────────────────────
  @Post("countries")
  @Roles("super_admin")
  createCountry(
    @Body() dto: CreateCountryDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.createCountry(dto, ctx.userId);
  }

  @Get("countries/:id")
  getCountry(@Param("id") id: string) {
    return this.service.getCountry(id);
  }

  @Public()
  @Get("countries/:id/features")
  getCountryFeatures(@Param("id") id: string) {
    return this.service.getCountryFeatureFlags(id);
  }

  @Patch("countries/:id")
  @Roles("super_admin", "country_manager")
  updateCountry(
    @Param("id") id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.updateCountry(
      id,
      body as Parameters<OrganisationService["updateCountry"]>[1],
      ctx.userId,
    );
  }

  @Delete("countries/:id")
  deleteCountry(): never {
    throw new MethodNotAllowedException("Countries cannot be deleted");
  }

  // ─── Store ─────────────────────────────────────────────────────────────
  @Post("stores")
  @Roles("super_admin", "country_manager")
  createStore(@Body() dto: CreateStoreDto, @CurrentUser() ctx: ScopeContext) {
    return this.service.createStore(dto, ctx);
  }

  @Get("stores/:id")
  getStore(@Param("id") id: string) {
    return this.service.getStore(id);
  }

  @Patch("stores/:id")
  @Roles("super_admin", "country_manager", "store_manager")
  updateStore(
    @Param("id") id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.updateStore(
      id,
      body as Parameters<OrganisationService["updateStore"]>[1],
      ctx,
    );
  }

  @Delete("stores/:id")
  deleteStore(): never {
    throw new MethodNotAllowedException("Stores cannot be deleted");
  }

  @Get("countries/:countryId/stores")
  listStores(
    @Param("countryId") countryId: string,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.listStores(countryId, ctx);
  }
}
