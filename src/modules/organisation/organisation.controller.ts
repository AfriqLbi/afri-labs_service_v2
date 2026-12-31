import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Headers,
  Query,
  Req,
  MethodNotAllowedException,
  BadRequestException,
} from "@nestjs/common";
import { Request } from "express";
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiQuery,
} from "@nestjs/swagger";
import { OrganisationService } from "./organisation.service";
import { CreateCompanyDto } from "./dto/create-company.dto";
import { CreateCountryDto } from "./dto/create-country.dto";
import { CreateStoreDto } from "./dto/create-store.dto";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { Public } from "../../shared/decorators/public.decorator";

type GeoRequest = Request & { detectedCountryIso?: string | null };

@ApiTags("Organisation")
@Controller()
export class OrganisationController {
  constructor(private readonly service: OrganisationService) {}

  // ─── Country Selector ──────────────────────────────────────────────────
  /**
   * GET /api/v1/selector/countries
   * Public. Returns active countries + stores for the company.
   * Also returns `suggestedCountryIso` based on client IP geolocation.
   */
  @Public()
  @Get("selector/countries")
  @ApiOperation({
    summary: "List active countries for the storefront country selector",
  })
  @ApiOkResponse({
    description: "Countries with stores and IP-based country suggestion",
  })
  @ApiQuery({
    name: "companyId",
    required: false,
    description:
      "Company ObjectId fallback when the X-Company-Id header is absent",
  })
  async getSelectorCountries(
    @Headers("x-company-id") companyIdHeader: string | undefined,
    @Query("companyId") companyIdQuery: string | undefined,
    @Req() req: GeoRequest,
  ) {
    const companyId = (companyIdHeader ?? companyIdQuery ?? "").trim();

    // If no companyId is provided, return all active countries across all
    // companies — the storefront reads this on boot before it knows its company.
    const countries = companyId
      ? await this.service.getSelectorData(companyId)
      : await this.service.getAllSelectorData();

    return {
      countries,
      suggestedCountryIso: req.detectedCountryIso ?? null,
    };
  }

  // ─── Company ───────────────────────────────────────────────────────────
  @Post("companies")
  @Roles("super_admin")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Create a company" })
  @ApiCreatedResponse({ description: "Company created" })
  createCompany(
    @Body() dto: CreateCompanyDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.createCompany(dto, ctx.userId);
  }

  /**
   * GET /api/v1/companies
   * Lists companies for admin screens; non-global callers see only their own.
   */
  @Get("companies")
  @Roles("super_admin", "finance", "country_manager", "store_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({
    summary: "List companies (scoped to caller unless global role)",
  })
  @ApiOkResponse({ description: "Company list" })
  listCompanies(@CurrentUser() ctx: ScopeContext) {
    return this.service.listCompanies(ctx);
  }

  @Get("companies/:id")
  @Roles("super_admin", "finance")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Get a company by ID" })
  getCompany(@Param("id") id: string) {
    return this.service.getCompany(id);
  }

  @Patch("companies/:id")
  @Roles("super_admin")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Update a company" })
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
  @ApiOperation({ summary: "Not allowed — companies cannot be deleted" })
  deleteCompany(): never {
    throw new MethodNotAllowedException("Companies cannot be deleted");
  }

  // ─── Country ───────────────────────────────────────────────────────────
  @Post("countries")
  @Roles("super_admin")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Create a country" })
  @ApiCreatedResponse({ description: "Country created" })
  async createCountry(
    @Headers("x-company-id") companyHeader: string | undefined,
    @Body() dto: CreateCountryDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    let companyId = [dto.companyId, companyHeader, ctx.companyId].find(
      (candidate): candidate is string =>
        typeof candidate === "string" &&
        candidate.trim().length > 0 &&
        candidate !== "global",
    );
    if (!companyId) {
      companyId = (await this.service.getDefaultCompanyId()) ?? undefined;
    }
    if (!companyId) {
      throw new BadRequestException({
        code: "VALIDATION_ERROR",
        message:
          "companyId is required — send it in the body or the X-Company-Id header",
      });
    }
    dto.companyId = companyId;
    dto.minorUnit = dto.minorUnit ?? 100;
    dto.returnWindowDays = dto.returnWindowDays ?? 14;
    return this.service.createCountry(dto, ctx.userId);
  }

  @Get("countries/:id")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Get a country by ID" })
  getCountry(@Param("id") id: string) {
    return this.service.getCountry(id);
  }

  @Public()
  @Get("countries/:id/features")
  @ApiOperation({ summary: "Get feature flags for a country (public)" })
  getCountryFeatures(@Param("id") id: string) {
    return this.service.getCountryFeatureFlags(id);
  }

  @Patch("countries/:id")
  @Roles("super_admin", "country_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Update a country" })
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
  @ApiOperation({ summary: "Not allowed — countries cannot be deleted" })
  deleteCountry(): never {
    throw new MethodNotAllowedException("Countries cannot be deleted");
  }

  // ─── Store ─────────────────────────────────────────────────────────────
  @Post("stores")
  @Roles("super_admin", "country_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Create a store" })
  @ApiCreatedResponse({ description: "Store created" })
  async createStore(
    @Headers("x-company-id") companyHeader: string | undefined,
    @Body() dto: CreateStoreDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    let companyId = [dto.companyId, companyHeader, ctx.companyId].find(
      (candidate): candidate is string =>
        typeof candidate === "string" &&
        candidate.trim().length > 0 &&
        candidate !== "global",
    );
    if (!companyId) {
      companyId = (await this.service.getDefaultCompanyId()) ?? undefined;
    }
    if (!companyId) {
      throw new BadRequestException({
        code: "VALIDATION_ERROR",
        message:
          "companyId is required — send it in the body or the X-Company-Id header",
      });
    }
    dto.companyId = companyId;
    dto.type = dto.type ?? "physical";
    if (!dto.code) {
      const derived = dto.name
        .replace(/[^A-Za-z0-9]/g, "")
        .toUpperCase()
        .slice(0, 5)
        .padEnd(3, "X");
      dto.code = derived.length > 0 ? derived : "STRXX";
    }
    return this.service.createStore(dto, ctx);
  }

  @Get("stores/:id")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Get a store by ID" })
  getStore(@Param("id") id: string) {
    return this.service.getStore(id);
  }

  @Patch("stores/:id")
  @Roles("super_admin", "country_manager", "store_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Update a store" })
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
  @ApiOperation({ summary: "Not allowed — stores cannot be deleted" })
  deleteStore(): never {
    throw new MethodNotAllowedException("Stores cannot be deleted");
  }

  @Get("countries/:countryId/stores")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "List stores for a country" })
  listStores(
    @Param("countryId") countryId: string,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.service.listStores(countryId, ctx);
  }
}
