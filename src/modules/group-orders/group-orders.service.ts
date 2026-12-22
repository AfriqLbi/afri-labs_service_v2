import {
  ForbiddenException,
  Injectable,
  MethodNotAllowedException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { InjectQueue } from "@nestjs/bullmq";
import { Model, Types } from "mongoose";
import { Queue } from "bullmq";
import * as crypto from "crypto";
import { GroupOrder, GroupOrderDocument } from "./schemas/group-order.schema";
import { ErrorCode } from "../../shared/types/error-codes";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

export const CLOSE_GROUP_ORDER_JOB = "close_group_order";

const MANAGER_ROLES = new Set(["store_manager", "country_manager", "super_admin"]);

@Injectable()
export class GroupOrdersService {
  constructor(
    @InjectModel(GroupOrder.name)
    private readonly groupOrderModel: Model<GroupOrderDocument>,
    @InjectQueue(QUEUE_NAMES.INVENTORY) // reuse inventory queue or any available; design uses a delayed job
    private readonly queue: Queue,
  ) {}

  /** Requirements: 8.2, 8.3 */
  async createGroupOrder(
    dto: {
      storeId: string;
      countryId: string;
      name: string;
      eventDate?: Date | null;
      spec: string;
      deadline: Date;
      minQty: number;
      payMode: string;
    },
    ctx: ScopeContext,
  ): Promise<GroupOrderDocument & { joinUrl: string }> {
    if (!ctx.roles.some((r) => MANAGER_ROLES.has(r))) {
      throw new ForbiddenException({ code: ErrorCode.FORBIDDEN });
    }

    const joinToken = crypto.randomBytes(18).toString("base64url");

    const doc = await this.groupOrderModel.create({
      storeId: new Types.ObjectId(dto.storeId),
      countryId: new Types.ObjectId(dto.countryId),
      organiserId: new Types.ObjectId(ctx.userId),
      name: dto.name,
      eventDate: dto.eventDate ?? null,
      spec: dto.spec,
      deadline: dto.deadline,
      minQty: dto.minQty,
      payMode: dto.payMode,
      members: [],
      joinToken,
      status: "open",
    });

    const id = String(doc._id);
    const delay = Math.max(0, dto.deadline.getTime() - Date.now());
    await this.queue.add(CLOSE_GROUP_ORDER_JOB, { groupOrderId: id }, { delay, jobId: `go:${id}` });

    const frontendUrl = process.env["FRONTEND_URL"] ?? "https://app.labi.ng";
    return Object.assign(doc.toObject(), { joinUrl: `${frontendUrl}/group-orders/${joinToken}` }) as unknown as GroupOrderDocument & { joinUrl: string };
  }

  /** Requirements: 8.2, 8.3 */
  async joinGroupOrder(
    token: string,
    memberDto: { name: string; userId?: string; guestEmail?: string },
  ): Promise<GroupOrderDocument> {
    const doc = await this.groupOrderModel.findOne({ joinToken: token }).exec();
    if (!doc) throw new NotFoundException({ code: ErrorCode.NOT_FOUND });

    if (doc.status !== "open") {
      throw new UnprocessableEntityException({ code: ErrorCode.GROUP_ORDER_CLOSED, message: "Group order is not accepting members" });
    }

    return (await this.groupOrderModel
      .findByIdAndUpdate(
        doc._id,
        {
          $push: {
            members: {
              userId: memberDto.userId ? new Types.ObjectId(memberDto.userId) : null,
              guestEmail: memberDto.guestEmail ?? null,
              name: memberDto.name,
              status: "pending",
            },
          },
        },
        { new: true },
      )
      .exec())!;
  }

  async updateMemberSpec(id: string, memberId: string, spec: string, ctx: ScopeContext): Promise<GroupOrderDocument> {
    return (await this.groupOrderModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(id), "members._id": new Types.ObjectId(memberId) },
        { $set: { "members.$.individualSpec": spec, "members.$.status": "submitted" } },
        { new: true },
      )
      .exec())!;
  }

  async closeManually(id: string, ctx: ScopeContext): Promise<GroupOrderDocument> {
    if (!ctx.roles.some((r) => MANAGER_ROLES.has(r))) {
      throw new ForbiddenException({ code: ErrorCode.FORBIDDEN });
    }
    return (await this.groupOrderModel
      .findByIdAndUpdate(id, { $set: { status: "closed" } }, { new: true })
      .exec())!;
  }

  async findAll(query: { storeId?: string; status?: string }, ctx: ScopeContext) {
    const filter: Record<string, unknown> = {};
    if (query.storeId) filter["storeId"] = new Types.ObjectId(query.storeId);
    if (query.status) filter["status"] = query.status;
    if (!ctx.roles.includes("super_admin")) {
      filter["storeId"] = { $in: ctx.storeIds.map((s) => new Types.ObjectId(s)) };
    }
    return this.groupOrderModel.find(filter).sort({ createdAt: -1 }).exec();
  }

  async findById(id: string): Promise<GroupOrderDocument> {
    const doc = await this.groupOrderModel.findById(id).exec();
    if (!doc) throw new NotFoundException({ code: ErrorCode.NOT_FOUND });
    return doc;
  }

  async findByToken(token: string): Promise<GroupOrderDocument> {
    const doc = await this.groupOrderModel.findOne({ joinToken: token }).exec();
    if (!doc) throw new NotFoundException({ code: ErrorCode.NOT_FOUND });
    return doc;
  }

  delete(): never {
    throw new MethodNotAllowedException("Group orders cannot be deleted");
  }
}
