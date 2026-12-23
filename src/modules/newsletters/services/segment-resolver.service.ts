import { Injectable, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import { Segment, SegmentDocument } from "../schemas/segment.schema";
import { User, UserDocument } from "../../auth/schemas/user.schema";
import {
  Suppression,
  SuppressionDocument,
} from "../../notifications/schemas/suppression.schema";
import {
  ConsentRecord,
  ConsentRecordDocument,
} from "../../notifications/schemas/consent-record.schema";

export const PREVIEW_SAMPLE_CAP = 10;

/**
 * SegmentResolverService – resolves a Segment to recipient emails.
 *
 * Algorithm 5 (design.md):
 *   1. Build AND-conjunction MongoDB query from filter rules.
 *   2. Query active Users matching the query.
 *   3. Remove addresses in the Suppression collection.
 *   4. Remove addresses whose latest ConsentRecord has marketingConsent=false
 *      or revokedAt != null.
 *   5. De-duplicate and return.
 *
 * Requirements: 43.2, 43.3, 43.4
 */
@Injectable()
export class SegmentResolverService {
  constructor(
    @InjectModel(Segment.name)
    private readonly segmentModel: Model<SegmentDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Suppression.name)
    private readonly suppressionModel: Model<SuppressionDocument>,
    @InjectModel(ConsentRecord.name)
    private readonly consentRecordModel: Model<ConsentRecordDocument>,
  ) {}

  async resolve(segmentId: string): Promise<string[]> {
    const segment = await this.segmentModel.findById(segmentId).exec();
    if (!segment) throw new NotFoundException("Segment not found");

    const query = buildMongoQuery(segment.filters ?? []);
    const users = await this.userModel
      .find({ ...query, status: "active" })
      .select("email")
      .exec();
    const candidates = users.map((u) => u.email.toLowerCase());

    // Fetch suppressed addresses in one query
    const suppressedDocs = await this.suppressionModel
      .find({ email: { $in: candidates } })
      .select("email")
      .lean()
      .exec();
    const suppressed = new Set(
      suppressedDocs.map((d) => d.email.toLowerCase()),
    );

    // Fetch revoked or non-consenting records
    const revokedDocs = await this.consentRecordModel
      .find({
        guestEmail: { $in: candidates },
        $or: [{ marketingConsent: false }, { revokedAt: { $ne: null } }],
      })
      .select("guestEmail")
      .lean()
      .exec();
    const noConsent = new Set(
      revokedDocs.map((d) => (d.guestEmail ?? "").toLowerCase()),
    );

    const seen = new Set<string>();
    const out: string[] = [];
    for (const email of candidates) {
      if (suppressed.has(email)) continue;
      if (noConsent.has(email)) continue;
      if (seen.has(email)) continue;
      seen.add(email);
      out.push(email);
    }
    return out;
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
}

/**
 * Pure: converts filter rules into a single MongoDB query (AND conjunction).
 * Supports operators: eq, ne, in, gt, lt, exists.
 * Exported for property tests.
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
 * Pure helper kept for property tests (in-memory suppression/consent maps).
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
