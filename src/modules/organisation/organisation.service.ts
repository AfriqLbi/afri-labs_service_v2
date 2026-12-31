import {
  Injectable,
  NotFoundException,
  ConflictException,
  UnprocessableEntityException,
  ForbiddenException,
  Inject,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Redis } from "ioredis";
import { Company, CompanyDocument } from "./schemas/company.schema";
import {
  Country,
  CountryDocument,
  FeatureFlags,
} from "./schemas/country.schema";
import { Store, StoreDocument } from "./schemas/store.schema";
import { AuditService } from "../../core/audit/audit.service";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CreateCompanyDto } from "./dto/create-company.dto";
import { CreateCountryDto } from "./dto/create-country.dto";
import { CreateStoreDto } from "./dto/create-store.dto";
import { REDIS_CLIENT } from "../../core/scope/feature-flag.guard";

/** TTL (seconds) for the selector cache entry. Requirement 2.5. */
const SELECTOR_CACHE_TTL_SECONDS = 60;

export interface SelectorStore {
  id: string;
  name: string;
  code: string;
  type: string;
  address: Record<string, unknown>;
}

export interface SelectorCountry {
  id: string;
  name: string;
  isoCode: string;
  currency: string;
  language: string;
  timeZone: string;
  minorUnit: number;
  status: string;
  guestCheckoutEnabled: boolean;
  returnWindowDays: number;
  gatewayPriority: string[];
  marketingConsentRequired: boolean;
  featureFlags: FeatureFlags;
  stores: SelectorStore[];
}

@Injectable()
export class OrganisationService {
  constructor(
    @InjectModel(Company.name)
    private readonly companyModel: Model<CompanyDocument>,
    @InjectModel(Country.name)
    private readonly countryModel: Model<CountryDocument>,
    @InjectModel(Store.name) private readonly storeModel: Model<StoreDocument>,
    private readonly auditService: AuditService,
    @Inject(REDIS_CLIENT)
    private readonly redis: Redis,
  ) {}

  // --- Company ---
  async createCompany(
    dto: CreateCompanyDto,
    actorId: string,
  ): Promise<CompanyDocument> {
    try {
      const company = await this.companyModel.create({ ...dto });
      this.auditService.enqueue({
        entity: "Company",
        entityId: String(company._id),
        action: "settings_changed",
        actorId,
      });
      return company;
    } catch (err: unknown) {
      if ((err as { code?: number }).code === 11000)
        throw new ConflictException("Company slug already exists");
      throw err;
    }
  }

  async getCompany(id: string): Promise<CompanyDocument> {
    const company = await this.companyModel.findById(id).exec();
    if (!company) throw new NotFoundException("Company not found");
    return company;
  }

  /**
   * Bootstrap tenant resolution: the single existing Company's id, or null.
   * Write paths (country/store create) use this when neither the payload,
   * the X-Company-Id header, nor the caller's JWT carries a company scope —
   * so first-run organisation setup never 400s on an id nobody knows yet.
   */
  async getDefaultCompanyId(): Promise<string | null> {
    const company = await this.companyModel
      .findOne()
      .select("_id")
      .lean()
      .exec();
    return company ? String(company._id) : null;
  }

  /**
   * List companies for admin/company screens.
   * super_admin and finance see every company; other callers see only the
   * company bound to their JWT scope (empty when their scope carries no
   * resolvable company id, so nothing outside their scope leaks).
   */
  async listCompanies(ctx: ScopeContext): Promise<CompanyDocument[]> {
    const globalRoles =
      ctx.roles.includes("super_admin") || ctx.roles.includes("finance");
    if (globalRoles) return this.companyModel.find().exec();

    const companyId = ctx.companyId;
    if (
      !companyId ||
      companyId === "global" ||
      !Types.ObjectId.isValid(companyId)
    ) {
      return [];
    }
    return this.companyModel
      .find({ _id: new Types.ObjectId(companyId) })
      .exec();
  }

  async updateCompany(
    id: string,
    updates: Partial<{ name: string; logoUrl: string; status: string }>,
    actorId: string,
  ): Promise<CompanyDocument> {
    if (
      updates.status === undefined ||
      !["active", "archived"].includes(updates.status ?? "")
    ) {
      delete updates.status;
    }
    const company = await this.companyModel
      .findByIdAndUpdate(id, { $set: updates }, { new: true })
      .exec();
    if (!company) throw new NotFoundException("Company not found");
    this.auditService.enqueue({
      entity: "Company",
      entityId: id,
      action: "settings_changed",
      actorId,
    });
    return company;
  }

  // --- Country ---
  async createCountry(
    dto: CreateCountryDto,
    actorId: string,
  ): Promise<CountryDocument> {
    try {
      const country = await this.countryModel.create({
        ...dto,
        companyId: new Types.ObjectId(dto.companyId as string),
      });
      this.auditService.enqueue({
        entity: "Country",
        entityId: String(country._id),
        action: "settings_changed",
        actorId,
        countryId: String(country._id),
      });
      return country;
    } catch (err: unknown) {
      if ((err as { code?: number }).code === 11000)
        throw new ConflictException(
          "Country isoCode already exists for this company",
        );
      throw err;
    }
  }

  async getCountry(id: string): Promise<CountryDocument> {
    const country = await this.countryModel.findById(id).exec();
    if (!country) throw new NotFoundException("Country not found");
    return country;
  }

  async getCountryFeatureFlags(id: string): Promise<FeatureFlags> {
    const country = await this.countryModel
      .findById(id)
      .select("featureFlags")
      .lean()
      .exec();
    if (!country) throw new NotFoundException("Country not found");
    return (
      (country as unknown as { featureFlags: FeatureFlags }).featureFlags ?? {}
    );
  }

  async updateCountry(
    id: string,
    updates: Partial<{
      name: string;
      status: string;
      isoCode: string;
      currency: string;
      minorUnit: number;
      timeZone: string;
      language: string;
      guestCheckoutEnabled: boolean;
      returnWindowDays: number;
      gatewayPriority: string[];
      marketingConsentRequired: boolean;
      featureFlags: Record<string, boolean>;
    }>,
    actorId: string,
  ): Promise<CountryDocument> {
    const country = await this.countryModel
      .findByIdAndUpdate(id, { $set: updates }, { new: true })
      .exec();
    if (!country) throw new NotFoundException("Country not found");
    this.auditService.enqueue({
      entity: "Country",
      entityId: id,
      action: "settings_changed",
      actorId,
      countryId: id,
    });
    // Invalidate selector caches (company-scoped and the no-header "all"
    // key) so saved settings are not re-served from a stale shape.
    // Requirement 2.5.
    try {
      await this.redis.del(
        `selector:${String(country.companyId)}`,
        "selector:all",
      );
    } catch {
      // Cache invalidation failure is non-fatal.
    }
    return country;
  }

  // --- Store ---
  async createStore(
    dto: CreateStoreDto,
    ctx: ScopeContext,
  ): Promise<StoreDocument> {
    // country_manager can only create stores in their own countries
    if (!ctx.roles.includes("super_admin")) {
      if (!ctx.countryIds.includes(dto.countryId)) {
        throw new ForbiddenException(
          "You can only create stores in your own countries",
        );
      }
    }
    try {
      const store = await this.storeModel.create({
        ...dto,
        countryId: new Types.ObjectId(dto.countryId),
        companyId: new Types.ObjectId(dto.companyId as string),
        code: (dto.code ?? "").toUpperCase(),
      });
      this.auditService.enqueue({
        entity: "Store",
        entityId: String(store._id),
        action: "settings_changed",
        actorId: ctx.userId,
        storeId: String(store._id),
        countryId: dto.countryId,
      });
      return store;
    } catch (err: unknown) {
      if ((err as { code?: number }).code === 11000)
        throw new ConflictException(
          "Store code already exists in this country",
        );
      throw err;
    }
  }

  async getStore(id: string): Promise<StoreDocument> {
    const store = await this.storeModel.findById(id).exec();
    if (!store) throw new NotFoundException("Store not found");
    return store;
  }

  async updateStore(
    id: string,
    updates: Partial<{
      name: string;
      status: string;
      settings: Record<string, unknown>;
      fulfillsFromPhysical: boolean;
    }>,
    ctx: ScopeContext,
  ): Promise<StoreDocument> {
    const existing = await this.storeModel.findById(id).exec();
    if (!existing) throw new NotFoundException("Store not found");
    if (existing.status === "archived") {
      throw new UnprocessableEntityException({
        code: "STORE_ARCHIVED",
        message: "Archived stores cannot be modified",
      });
    }
    if (!ctx.roles.includes("super_admin") && !ctx.storeIds.includes(id)) {
      throw new ForbiddenException("Scope violation");
    }
    const store = await this.storeModel
      .findByIdAndUpdate(id, { $set: updates }, { new: true })
      .exec();
    if (!store) throw new NotFoundException("Store not found");
    this.auditService.enqueue({
      entity: "Store",
      entityId: id,
      action: "settings_changed",
      actorId: ctx.userId,
      storeId: id,
    });
    // Invalidate selector caches (company-scoped and the no-header "all"
    // key). Requirement 2.5.
    try {
      await this.redis.del(
        `selector:${String(store.companyId)}`,
        "selector:all",
      );
    } catch {
      // Cache invalidation failure is non-fatal.
    }
    return store;
  }

  /**
   * Returns active countries (with their active stores) for the given company.
   * Results are cached in Redis for 60 seconds under key `selector:{companyId}`.
   * Requirements 2.1 – 2.5.
   */
  async getSelectorData(companyId: string): Promise<SelectorCountry[]> {
    const cacheKey = `selector:${companyId}`;

    try {
      const cached = await this.redis.get(cacheKey);
      if (cached !== null) {
        return JSON.parse(cached) as SelectorCountry[];
      }
    } catch {
      // Redis miss/failure — fall through to Mongo.
    }

    // Query active countries for this company.
    const countries = await this.countryModel
      .find({
        companyId: new Types.ObjectId(companyId),
        status: "active",
      })
      .lean()
      .exec();

    // Collect all country IDs to batch-fetch stores.
    const countryIds = countries.map((c) => c._id);

    // Query active stores scoped to those countries.
    const stores = await this.storeModel
      .find({
        countryId: { $in: countryIds },
        status: "active",
      })
      .lean()
      .exec();

    // Group stores by countryId string for fast lookup.
    const storesByCountry = new Map<string, SelectorStore[]>();
    for (const store of stores) {
      const key = String(store.countryId);
      const list = storesByCountry.get(key) ?? [];
      list.push({
        id: String(store._id),
        name: store.name,
        code: store.code,
        type: store.type,
        address: (store.address ?? {}) as Record<string, unknown>,
      });
      storesByCountry.set(key, list);
    }

    const result: SelectorCountry[] = countries.map((country) => ({
      id: String(country._id),
      name: country.name,
      isoCode: country.isoCode,
      currency: country.currency,
      language: country.language,
      timeZone: country.timeZone,
      minorUnit: country.minorUnit ?? 2,
      status: country.status ?? "active",
      guestCheckoutEnabled:
        (country as unknown as { guestCheckoutEnabled?: boolean })
          .guestCheckoutEnabled ?? true,
      returnWindowDays:
        (country as unknown as { returnWindowDays?: number })
          .returnWindowDays ?? 14,
      gatewayPriority: country.gatewayPriority ?? [],
      marketingConsentRequired:
        (country as unknown as { marketingConsentRequired?: boolean })
          .marketingConsentRequired ?? false,
      featureFlags:
        (country as unknown as { featureFlags: FeatureFlags }).featureFlags ??
        ({} as FeatureFlags),
      stores: storesByCountry.get(String(country._id)) ?? [],
    }));

    try {
      await this.redis.setex(
        cacheKey,
        SELECTOR_CACHE_TTL_SECONDS,
        JSON.stringify(result),
      );
    } catch {
      // Cache write failure is non-fatal.
    }

    return result;
  }

  /**
   * Returns selector data for ALL active companies — used when no companyId
   * header is provided (storefront boot before company context is known).
   */
  async getAllSelectorData(): Promise<SelectorCountry[]> {
    const cacheKey = `selector:all`;
    try {
      const cached = await this.redis.get(cacheKey);
      if (cached !== null) return JSON.parse(cached) as SelectorCountry[];
    } catch {
      /* fall through */
    }

    const countries = await this.countryModel
      .find({ status: "active" })
      .lean()
      .exec();

    const countryIds = countries.map((c) => c._id);
    const stores = await this.storeModel
      .find({ countryId: { $in: countryIds }, status: "active" })
      .lean()
      .exec();

    const storesByCountry = new Map<string, SelectorStore[]>();
    for (const store of stores) {
      const key = String(store.countryId);
      const list = storesByCountry.get(key) ?? [];
      list.push({
        id: String(store._id),
        name: store.name,
        code: store.code,
        type: store.type,
        address: (store.address ?? {}) as Record<string, unknown>,
      });
      storesByCountry.set(key, list);
    }

    const result: SelectorCountry[] = countries.map((country) => ({
      id: String(country._id),
      name: country.name,
      isoCode: country.isoCode,
      currency: country.currency,
      language: country.language,
      timeZone: country.timeZone,
      minorUnit: country.minorUnit ?? 2,
      status: country.status ?? "active",
      guestCheckoutEnabled:
        (country as unknown as { guestCheckoutEnabled?: boolean })
          .guestCheckoutEnabled ?? true,
      returnWindowDays:
        (country as unknown as { returnWindowDays?: number })
          .returnWindowDays ?? 14,
      gatewayPriority: country.gatewayPriority ?? [],
      marketingConsentRequired:
        (country as unknown as { marketingConsentRequired?: boolean })
          .marketingConsentRequired ?? false,
      featureFlags:
        (country as unknown as { featureFlags: FeatureFlags }).featureFlags ??
        ({} as FeatureFlags),
      stores: storesByCountry.get(String(country._id)) ?? [],
    }));

    try {
      await this.redis.setex(
        cacheKey,
        SELECTOR_CACHE_TTL_SECONDS,
        JSON.stringify(result),
      );
    } catch {
      /* non-fatal */
    }

    return result;
  }

  async listStores(
    countryId: string,
    ctx: ScopeContext,
  ): Promise<StoreDocument[]> {
    const filter = ctx.roles.includes("super_admin")
      ? { countryId: new Types.ObjectId(countryId) }
      : {
          countryId: new Types.ObjectId(countryId),
          _id: { $in: ctx.storeIds.map((id) => new Types.ObjectId(id)) },
        };
    return this.storeModel.find(filter).exec();
  }

  async isCountryPaused(countryId: string): Promise<boolean> {
    const country = await this.countryModel.findById(countryId).exec();
    return country?.status === "paused";
  }
}
