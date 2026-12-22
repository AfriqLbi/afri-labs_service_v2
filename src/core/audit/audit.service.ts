import { Injectable } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { QUEUE_NAMES } from "../queues/queue-names";
import { AuditAction } from "./schemas/audit-log.schema";

export interface AuditJobPayload {
  entity: string;
  entityId: string;
  action: AuditAction | string;
  actorId: string;
  storeId?: string | null;
  countryId?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  ip?: string | null;
  userAgent?: string | null;
}

@Injectable()
export class AuditService {
  constructor(
    @InjectQueue(QUEUE_NAMES.AUDIT)
    private readonly auditQueue: Queue,
  ) {}

  enqueue(payload: AuditJobPayload): void {
    // Fire-and-forget: failures are isolated from the caller
    this.auditQueue
      .add("write-audit-log", {
        ...payload,
        timestamp: new Date().toISOString(),
      })
      .catch(() => {
        // Intentionally swallowed — audit failures must never surface to callers
      });
  }
}
