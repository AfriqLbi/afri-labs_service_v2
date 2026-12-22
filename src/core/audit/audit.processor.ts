import { Processor, WorkerHost } from "@nestjs/bullmq";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import { Job } from "bullmq";
import { QUEUE_NAMES } from "../queues/queue-names";
import { AuditLog, AuditLogDocument } from "./schemas/audit-log.schema";

@Processor(QUEUE_NAMES.AUDIT)
export class AuditProcessor extends WorkerHost {
  constructor(
    @InjectModel(AuditLog.name)
    private readonly auditLogModel: Model<AuditLogDocument>,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    const payload = job.data as Record<string, unknown>;
    await this.auditLogModel.create({
      entity: payload["entity"],
      entityId: payload["entityId"],
      action: payload["action"],
      actorId: payload["actorId"],
      storeId: payload["storeId"] ?? null,
      countryId: payload["countryId"] ?? null,
      before: payload["before"] ?? null,
      after: payload["after"] ?? null,
      ip: payload["ip"] ?? null,
      userAgent: payload["userAgent"] ?? null,
      timestamp: payload["timestamp"]
        ? new Date(payload["timestamp"] as string)
        : new Date(),
    });
  }
}
