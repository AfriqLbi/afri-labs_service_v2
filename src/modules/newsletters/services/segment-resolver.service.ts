import { Injectable, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import { Segment, SegmentDocument } from "../schemas/segment.schema";
import { User, UserDocument } from "../../auth/schemas/user.schema";

export const PREVIEW_SAMPLE_CAP = 10;

/**
 * SegmentResolverService – resolves a Segment to recipient emails using
 * AND conjunction of filter rules, suppression and consent filtering.
 *
 * Pure filter helpers are exported for property testing.
 * Requirements: 43.2, 43.3, 43.4
 */
@Injectable()
export class SegmentResolverService {
  /** In-memory suppression set pending a Suppression MongoDB model. */
  private readonly suppressed = new Set<string>();
  /** In-memory consent map pending a ConsentRecord MongoDB model. */
  private readonly consent: Map<string, boolean> = new Map();

  constructor(
    @InjectModel(Segment.name)
    private readonly segmentModel: Model<SegmentDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {}

  async resolve(segmentId: string): Promise<string[]> {
    const segment = await this.segmentModel.findById(segmentId).exec();
    if (!segment) throw new NotFoundException("Segment not found");
    const query = buildMongoQuery(segment.filters ?? []);
    const users = await this.userModel
      .find({ ...query, status: "active" })
      .select("email")
      .exec();
    let emails = users.map((u) => u.email);
    emails = applySuppressionAndConsent(emails, this.suppressed, this.consent);
    return emails;
  }

  async preview(
    segmentId: string,
  ): Promise<{ count: number; sample: string[] }> {
    const emails = await this.resolve(segmentId);
    return {
      count: emails.length,
      sample: emails.slice(0, PREVIEW_SAMPLE_CAP),
    };
  }

  suppress(email: string): void {
    this.suppressed.add(email);
  }

  setConsent(email: string, allowed: boolean): void {
    this.consent.set(email, allowed);
  }
}

/**
 * Pure: converts filter rules into a single MongoDB query (AND conjunction).
 * Supports operators: eq, ne, in, gt, lt, exists.
 */
export function buildMongoQuery(
  filters: Segment["filters"],
): Record<string, unknown> {
  const query: Record<string, unknown> = {};
  for (const f of filters) {
    switch (f.operator) {
      case "eq":
        query[f.field] = f.value;
        break;
      case "ne":
        query[f.field] = { $ne: f.value };
        break;
      case "in":
        query[f.field] = { $in: f.value };
        break;
      case "gt":
        query[f.field] = { $gt: f.value };
        break;
      case "lt":
        query[f.field] = { $lt: f.value };
        break;
      case "exists":
        query[f.field] = { $exists: Boolean(f.value) };
        break;
      default:
        query[f.field] = f.value;
    }
  }
  return query;
}

/**
 * Pure: keeps only emails that are not suppressed and either have an
 * explicit consent=true record or no consent record at all (default allow
 * for registered users; guests require explicit consent elsewhere).
 */
export function applySuppressionAndConsent(
  emails: string[],
  suppressed: Set<string>,
  consent: Map<string, boolean>,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const email of emails) {
    if (suppressed.has(email)) continue;
    const consentValue = consent.get(email);
    if (consentValue === false) continue;
    if (seen.has(email)) continue;
    seen.add(email);
    out.push(email);
  }
  return out;
}
