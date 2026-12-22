import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";

import {
  SupportTicket,
  SupportTicketDocument,
  SupportTicketStatus,
} from "./schemas/support-ticket.schema";
import { AuditService } from "../../core/audit/audit.service";
import { ErrorCode } from "../../shared/types/error-codes";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CreateSupportTicketDto } from "./dto/create-support-ticket.dto";

/** Roles permitted to list and update tickets (store_staff and above). */
const STAFF_ROLES: ReadonlySet<string> = new Set([
  "store_staff",
  "store_manager",
  "country_manager",
  "super_admin",
  "tailor",
  "finance",
]);

/**
 * SupportService — support inbox lifecycle (Tasks 16.2 / Requirements 11.2–11.5).
 *
 *   createTicket()     — insert with `status = open`; enqueue audit job
 *                        `support_ticket_created` (Requirement 11.2).
 *
 *   assignTicket()     — set `assignedStaffId`; transition `open` →
 *                        `in_progress` (Requirement 11.3).
 *
 *   updateStatus()     — stamp `resolvedAt` on entry to `resolved` and
 *                        `closedAt` on entry to `closed` (Requirements 11.4,
 *                        11.5). A ticket whose current status is `closed` is
 *                        terminal: every further status mutation is rejected
 *                        with HTTP 422 TICKET_ALREADY_CLOSED
 *                        (Requirement 11.5 / Property 12).
 *
 *   findById() / findAll() / findForCaller() — scoped reads; customers see
 *                        only their own tickets, staff only tickets within
 *                        their store scope (Requirement 11.6).
 */
@Injectable()
export class SupportService {
  constructor(
    @InjectModel(SupportTicket.name)
    private readonly ticketModel: Model<SupportTicketDocument>,
    private readonly auditService: AuditService,
  ) {}

  // ─── Create ────────────────────────────────────────────────────────────────

  /**
   * Create a support ticket with `status = open` and enqueue the
   * `support_ticket_created` audit job (Requirement 11.2).
   */
  async createTicket(
    dto: CreateSupportTicketDto,
    ctx: ScopeContext | null,
  ): Promise<SupportTicketDocument> {
    const doc = await this.ticketModel.create({
      storeId: new Types.ObjectId(dto.storeId),
      countryId: new Types.ObjectId(dto.countryId),
      customerId: dto.customerId
        ? new Types.ObjectId(dto.customerId)
        : ctx && ctx.roles.includes("customer")
          ? new Types.ObjectId(ctx.userId)
          : null,
      orderId: dto.orderId ? new Types.ObjectId(dto.orderId) : null,
      subject: dto.subject,
      description: dto.description,
      channel: dto.channel,
      status: "open",
      assignedStaffId: null,
      resolvedAt: null,
      closedAt: null,
    });

    this.auditService.enqueue({
      entity: "SupportTicket",
      entityId: String((doc as { _id: Types.ObjectId })._id),
      action: "support_ticket_created",
      actorId: ctx?.userId ?? dto.customerId ?? "customer",
      storeId: dto.storeId,
      countryId: dto.countryId,
      before: null,
      after: { status: "open", channel: dto.channel },
    });

    return doc;
  }

  // ─── Assign ────────────────────────────────────────────────────────────────

  /**
   * Assign a ticket to a staff member; an `open` ticket also transitions to
   * `in_progress` (Requirement 11.3).
   */
  async assignTicket(
    id: string,
    staffId: string,
    ctx: ScopeContext,
  ): Promise<SupportTicketDocument> {
    const doc = await this.findById(id);
    this.assertWriteAccess(doc, ctx);

    const updated = await this.ticketModel
      .findByIdAndUpdate(
        new Types.ObjectId(id),
        {
          $set: {
            assignedStaffId: new Types.ObjectId(staffId),
            ...(doc.status === "open" ? { status: "in_progress" } : {}),
          },
        },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `SupportTicket ${id} not found`,
      });
    }

    return updated;
  }

  // ─── Status updates ────────────────────────────────────────────────────────

  /**
   * Transition a ticket's status (Requirements 11.4, 11.5).
   *
   * Closed-state finality: when the ticket is already `closed`, ANY further
   * status mutation is rejected with HTTP 422 TICKET_ALREADY_CLOSED —
   * regardless of the requested target status (Property 12).
   *
   * `resolvedAt` is stamped on entry to `resolved`; `closedAt` on entry to
   * `closed`.
   */
  async updateStatus(
    id: string,
    newStatus: SupportTicketStatus,
    ctx: ScopeContext,
  ): Promise<SupportTicketDocument> {
    const doc = await this.findById(id);
    this.assertWriteAccess(doc, ctx);

    // Requirement 11.5 — closed tickets are terminal.
    if (doc.status === "closed") {
      throw new UnprocessableEntityException({
        code: ErrorCode.TICKET_ALREADY_CLOSED,
        message: `SupportTicket ${id} is closed and cannot be re-opened or further transitioned`,
      });
    }

    // Self-transition is rejected as a no-op error to keep the audit trail
    // meaningful; every legal distinct target is allowed from any live state
    // per design.md § SupportModule ("any → closed").
    if (newStatus === doc.status) {
      throw new UnprocessableEntityException({
        code: ErrorCode.ORDER_TRANSITION_INVALID,
        message: `SupportTicket ${id} is already in status '${newStatus}'`,
      });
    }

    const now = new Date();
    const $set: Record<string, unknown> = { status: newStatus };
    if (newStatus === "resolved") $set["resolvedAt"] = now;
    if (newStatus === "closed") $set["closedAt"] = now;

    const updated = await this.ticketModel
      .findByIdAndUpdate(new Types.ObjectId(id), { $set }, { new: true })
      .exec();

    if (!updated) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `SupportTicket ${id} not found`,
      });
    }

    return updated;
  }

  // ─── Read ──────────────────────────────────────────────────────────────────

  /**
   * Load a single SupportTicket; throws NotFoundException when missing.
   */
  async findById(id: string): Promise<SupportTicketDocument> {
    const doc = await this.ticketModel
      .findById(new Types.ObjectId(id))
      .exec();

    if (!doc) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `SupportTicket ${id} not found`,
      });
    }

    return doc;
  }

  /**
   * Scope-filtered listing (Requirement 11.6).
   *
   * super_admin sees all tickets; staff see tickets inside their storeIds
   * scope; customer-role callers see only their own tickets.
   */
  async findAll(
    ctx: ScopeContext,
    filter?: { storeId?: string; status?: string; orderId?: string },
  ): Promise<SupportTicketDocument[]> {
    const query: Record<string, unknown> = {};

    if (filter?.storeId) {
      query["storeId"] = new Types.ObjectId(filter.storeId);
    }
    if (filter?.status) {
      query["status"] = filter.status;
    }
    if (filter?.orderId) {
      query["orderId"] = new Types.ObjectId(filter.orderId);
    }

    if (!ctx.roles.includes("super_admin")) {
      const isStaff = ctx.roles.some((r) => r !== "customer");
      if (isStaff) {
        query["storeId"] = filter?.storeId
          ? new Types.ObjectId(filter.storeId)
          : { $in: ctx.storeIds.map((id) => new Types.ObjectId(id)) };
      } else {
        query["customerId"] = new Types.ObjectId(ctx.userId);
      }
    }

    return this.ticketModel.find(query).exec();
  }

  /**
   * Load a ticket after enforcing caller access: staff within store scope,
   * customers only their own tickets (Requirement 11.6).
   */
  async findForCaller(
    id: string,
    ctx: ScopeContext,
  ): Promise<SupportTicketDocument> {
    const doc = await this.findById(id);
    this.assertWriteAccess(doc, ctx);
    return doc;
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /** Access predicate mirroring the Phase 2 scoped-read conventions. */
  private assertWriteAccess(
    doc: SupportTicketDocument,
    ctx: ScopeContext,
  ): void {
    if (ctx.roles.includes("super_admin")) return;

    const isStaff = ctx.roles.some((r) => STAFF_ROLES.has(r));
    if (isStaff) {
      const docStoreId = String(doc.storeId);
      if (!ctx.storeIds.includes(docStoreId)) {
        throw new ForbiddenException({
          code: ErrorCode.SCOPE_VIOLATION,
          message: `SupportTicket belongs to store ${docStoreId}, which is outside your scope`,
        });
      }
      return;
    }

    const docCustomerId = doc.customerId ? String(doc.customerId) : null;
    if (!docCustomerId || docCustomerId !== ctx.userId) {
      throw new ForbiddenException({
        code: ErrorCode.SCOPE_VIOLATION,
        message: "Customers may only access their own support tickets",
      });
    }
  }
}
