import {
  ForbiddenException,
  Injectable,
  MethodNotAllowedException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { AlterationRequest, AlterationRequestDocument } from "./schemas/alteration-request.schema";
import { AuditService } from "../../core/audit/audit.service";
import { ErrorCode } from "../../shared/types/error-codes";
import { ScopeContext } from "../../shared/types/scope-context.types";

const MANAGER_ROLES = new Set(["store_manager", "country_manager", "super_admin"]);
const STAFF_ROLES = new Set(["store_staff", "store_manager", "country_manager", "super_admin", "tailor"]);

const VALID_TRANSITIONS: Record<string, string[]> = {
  under_review: ["in_progress", "rejected"],
  in_progress: ["completed"],
};

const TERMINAL_STATUSES = new Set(["completed", "rejected"]);

@Injectable()
export class AlterationsService {
  constructor(
    @InjectModel(AlterationRequest.name)
    private readonly alterationModel: Model<AlterationRequestDocument>,
    private readonly auditService: AuditService,
  ) {}

  /** Requirements: 10.2, 10.3 */
  async createAlteration(
    dto: {
      orderId: string;
      storeId: string;
      countryId: string;
      customerId: string;
      lineRef: string;
      description: string;
      warrantyExpiresAt: Date;
      measurements?: Record<string, number> | null;
      referenceImageUrls?: string[];
      notes?: string | null;
    },
    ctx: ScopeContext,
  ): Promise<AlterationRequestDocument> {
    if (dto.warrantyExpiresAt <= new Date()) {
      throw new UnprocessableEntityException({
        code: ErrorCode.WARRANTY_EXPIRED,
        message: "Warranty has expired",
      });
    }

    const doc = await this.alterationModel.create({
      orderId: new Types.ObjectId(dto.orderId),
      storeId: new Types.ObjectId(dto.storeId),
      countryId: new Types.ObjectId(dto.countryId),
      customerId: new Types.ObjectId(dto.customerId),
      lineRef: dto.lineRef,
      description: dto.description,
      measurements: dto.measurements ?? null,
      referenceImageUrls: dto.referenceImageUrls ?? [],
      warrantyExpiresAt: dto.warrantyExpiresAt,
      status: "requested",
      notes: dto.notes ?? null,
    });

    this.auditService.enqueue({
      entity: "AlterationRequest",
      entityId: String(doc._id),
      action: "alteration_request_created",
      actorId: ctx.userId,
      storeId: dto.storeId,
      countryId: dto.countryId,
      before: null,
      after: { status: "requested" },
    });

    return doc;
  }

  /** Requirements: 10.3 */
  async assignStaff(id: string, staffId: string, ctx: ScopeContext): Promise<AlterationRequestDocument> {
    if (!ctx.roles.some((r) => MANAGER_ROLES.has(r))) {
      throw new ForbiddenException({ code: ErrorCode.FORBIDDEN });
    }

    const doc = await this.findById(id);
    if (doc.status !== "requested") {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `Cannot assign staff to alteration with status '${doc.status}'`,
      });
    }

    return (await this.alterationModel
      .findByIdAndUpdate(
        id,
        { $set: { assignedStaffId: new Types.ObjectId(staffId), status: "under_review" } },
        { new: true },
      )
      .exec())!;
  }

  /** Requirements: 10.4 */
  async updateStatus(id: string, newStatus: string, ctx: ScopeContext): Promise<AlterationRequestDocument> {
    if (!ctx.roles.some((r) => STAFF_ROLES.has(r))) {
      throw new ForbiddenException({ code: ErrorCode.FORBIDDEN });
    }

    const doc = await this.findById(id);
    const allowed = VALID_TRANSITIONS[doc.status] ?? [];

    if (!allowed.includes(newStatus)) {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `Cannot transition alteration from '${doc.status}' to '${newStatus}'`,
      });
    }

    const updates: Record<string, unknown> = { status: newStatus };
    if (TERMINAL_STATUSES.has(newStatus)) {
      updates["resolvedAt"] = new Date();
    }

    return (await this.alterationModel
      .findByIdAndUpdate(id, { $set: updates }, { new: true })
      .exec())!;
  }

  async findAll(query: { storeId?: string; status?: string; customerId?: string }, ctx: ScopeContext) {
    const filter: Record<string, unknown> = {};
    if (!ctx.roles.includes("super_admin")) {
      filter["storeId"] = { $in: ctx.storeIds.map((s) => new Types.ObjectId(s)) };
    }
    if (query.storeId) filter["storeId"] = new Types.ObjectId(query.storeId);
    if (query.status) filter["status"] = query.status;
    if (query.customerId) filter["customerId"] = new Types.ObjectId(query.customerId);
    return this.alterationModel.find(filter).sort({ createdAt: -1 }).exec();
  }

  async findById(id: string): Promise<AlterationRequestDocument> {
    const doc = await this.alterationModel.findById(id).exec();
    if (!doc) throw new NotFoundException({ code: ErrorCode.NOT_FOUND });
    return doc;
  }

  delete(): never {
    throw new MethodNotAllowedException("Alteration requests cannot be deleted");
  }
}
