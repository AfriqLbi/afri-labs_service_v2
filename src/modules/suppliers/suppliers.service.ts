import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  MethodNotAllowedException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";

import { Supplier, SupplierDocument } from "./schemas/supplier.schema";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CreateSupplierDto } from "./dto/create-supplier.dto";
import { UpdateSupplierDto } from "./dto/update-supplier.dto";

/** Roles that may create or update suppliers (Requirements 3.2, 3.3). */
const SUPPLIER_WRITE_ROLES: ReadonlySet<string> = new Set([
  "super_admin",
  "country_manager",
]);

/** Only super_admin may update an existing supplier record (Requirement 3.3). */
const SUPPLIER_UPDATE_ROLES: ReadonlySet<string> = new Set(["super_admin"]);

/**
 * SuppliersService — supplier directory CRUD (Requirements 3.1 – 3.4).
 *
 * - create: requires super_admin or country_manager; validates countryCode is
 *   exactly 2 characters (ISO 3166-1 alpha-2). Returns HTTP 201.
 * - findAll: lists suppliers scoped to companyId; super_admin bypasses
 *   scoping and the "global" companyId sentinel is treated as unscoped.
 * - findOne: returns a single supplier by id.
 * - update: requires super_admin; partial field update, no hard delete.
 * - delete: always throws MethodNotAllowedException (HTTP 405).
 */
@Injectable()
export class SuppliersService {
  constructor(
    @InjectModel(Supplier.name)
    private readonly supplierModel: Model<SupplierDocument>,
  ) {}

  /**
   * Create a new supplier.
   *
   * Requirement 3.2: super_admin or country_manager only.
   * Requirement 3.1: countryCode validated as 2-letter ISO alpha-2.
   */
  async create(
    dto: CreateSupplierDto,
    ctx: ScopeContext,
  ): Promise<SupplierDocument> {
    const hasWriteRole = ctx.roles.some((r) => SUPPLIER_WRITE_ROLES.has(r));
    if (!hasWriteRole) {
      throw new ForbiddenException(
        "Only super_admin or country_manager may create suppliers",
      );
    }

    // Validate countryCode is exactly 2 alphabetic characters (ISO 3166-1 alpha-2)
    if (!/^[A-Za-z]{2}$/.test(dto.countryCode)) {
      throw new UnprocessableEntityException(
        "countryCode must be a 2-letter ISO 3166-1 alpha-2 code",
      );
    }

    // Client-supplied companyId must be a valid ObjectId before it reaches
    // `new Types.ObjectId(...)`; an invalid value is a 400 VALIDATION_ERROR,
    // never a 500 cast error (mirrors the DTO's @IsMongoId() guard).
    if (!Types.ObjectId.isValid(dto.companyId)) {
      throw new BadRequestException(
        "companyId must be a valid MongoDB ObjectId",
      );
    }

    const supplier = await this.supplierModel.create({
      ...dto,
      companyId: new Types.ObjectId(dto.companyId),
      countryCode: dto.countryCode.toUpperCase(),
    });

    return supplier;
  }

  /**
   * List all suppliers scoped to a companyId.
   *
   * Requirement 3.1: results are scoped to the caller's companyId.
   */
  async findAll(
    query: { companyId?: string; status?: string },
    ctx: ScopeContext,
  ): Promise<SupplierDocument[]> {
    // Scope resolution mirrors auth.service listUsers:
    //   - super_admin bypasses scoping (sees every supplier);
    //   - an explicit companyId query param is client-supplied, so an invalid
    //     value is a 400 VALIDATION_ERROR rather than a cast throw;
    //   - the JWT companyId sentinel "global" (super_admin / scopeless staff)
    //     and missing-or-invalid scope ids mean "no company filter", never an
    //     ObjectId cast. Scopeless non-super_admins see no suppliers rather
    //     than the whole directory.
    const isSuperAdmin = ctx.roles.includes("super_admin");
    const filter: Record<string, unknown> = {};

    if (query.companyId) {
      if (!Types.ObjectId.isValid(query.companyId)) {
        throw new BadRequestException(
          "companyId must be a valid MongoDB ObjectId",
        );
      }
      filter["companyId"] = new Types.ObjectId(query.companyId);
    } else if (!isSuperAdmin) {
      const scopedCompanyId =
        ctx.companyId && ctx.companyId !== "global" ? ctx.companyId : undefined;
      if (scopedCompanyId && Types.ObjectId.isValid(scopedCompanyId)) {
        filter["companyId"] = new Types.ObjectId(scopedCompanyId);
      } else {
        // No resolvable company scope (e.g. "global" sentinel) — nothing is
        // visible to a scoped caller instead of throwing or leaking all rows.
        filter["companyId"] = { $in: [] };
      }
    }

    if (query.status) {
      filter["status"] = query.status;
    }

    return this.supplierModel.find(filter).exec();
  }

  /**
   * Fetch a single supplier by id.
   *
   * Throws NotFoundException if the supplier does not exist.
   */
  async findOne(id: string, ctx: ScopeContext): Promise<SupplierDocument> {
    // Route param ids are client-supplied: reject non-hex values with a 400
    // instead of letting Mongoose throw a cast error (HTTP 500).
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException("id must be a valid MongoDB ObjectId");
    }

    const supplier = await this.supplierModel.findById(id).exec();
    if (!supplier) {
      throw new NotFoundException("Supplier not found");
    }

    // Scope guard: non-super_admins may only view suppliers for their company.
    if (
      !ctx.roles.includes("super_admin") &&
      String(supplier.companyId) !== ctx.companyId
    ) {
      throw new ForbiddenException("Scope violation");
    }

    return supplier;
  }

  /**
   * Update supplier fields.
   *
   * Requirement 3.3: requires super_admin; no hard delete.
   */
  async update(
    id: string,
    dto: UpdateSupplierDto,
    ctx: ScopeContext,
  ): Promise<SupplierDocument> {
    const hasUpdateRole = ctx.roles.some((r) => SUPPLIER_UPDATE_ROLES.has(r));
    if (!hasUpdateRole) {
      throw new ForbiddenException("Only super_admin may update suppliers");
    }

    // Validate countryCode when provided
    if (
      dto.countryCode !== undefined &&
      !/^[A-Za-z]{2}$/.test(dto.countryCode)
    ) {
      throw new UnprocessableEntityException(
        "countryCode must be a 2-letter ISO 3166-1 alpha-2 code",
      );
    }

    const updates: Record<string, unknown> = { ...dto };
    if (dto.countryCode) {
      updates["countryCode"] = dto.countryCode.toUpperCase();
    }

    // Route param ids are client-supplied: reject non-hex values with a 400
    // instead of letting Mongoose throw a cast error (HTTP 500).
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException("id must be a valid MongoDB ObjectId");
    }

    const supplier = await this.supplierModel
      .findByIdAndUpdate(id, { $set: updates }, { new: true })
      .exec();

    if (!supplier) {
      throw new NotFoundException("Supplier not found");
    }

    return supplier;
  }

  /**
   * Hard-delete is not permitted.
   *
   * Requirement 3.4: always returns HTTP 405.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  delete(_id: string): never {
    throw new MethodNotAllowedException(
      "Suppliers cannot be deleted; set status to inactive instead",
    );
  }
}
