import { Injectable, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import {
  MeasurementProfile,
  MeasurementProfileDocument,
} from "./schemas/measurement-profile.schema";
import { UpsertMeasurementProfileDto } from "./dto/upsert-measurement-profile.dto";
import { ErrorCode } from "../../shared/types/error-codes";

/** Storefront-facing serialized profile shape. */
export interface SerializedProfile {
  _id: string;
  userId: string;
  countryId: string;
  garmentType: string | null;
  garmentLabel: string | null;
  measurements: { key: string; label: string; value: number }[];
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * MeasurementProfilesService
 *
 * Storage model: one document per (customerId, countryId, garmentType).
 * API model: accepts and returns the storefront's array-of-fields shape,
 * so `src/lib/api.ts`'s MeasurementField[] round-trips unchanged.
 */
@Injectable()
export class MeasurementProfilesService {
  constructor(
    @InjectModel(MeasurementProfile.name)
    private readonly profileModel: Model<MeasurementProfileDocument>,
  ) {}

  // ─── Serialization ─────────────────────────────────────────────────────────

  private serialize(doc: MeasurementProfileDocument): SerializedProfile {
    const plain = (doc.toObject ? doc.toObject() : { ...doc }) as Record<
      string,
      unknown
    >;

    const rawFields = (plain["fields"] ?? []) as {
      key: string;
      label: string;
      value: number;
    }[];

    // Fall back to rebuilding entries from the derived map when fields are absent
    const measurements =
      rawFields.length > 0
        ? rawFields.map((f) => ({ key: f.key, label: f.label, value: f.value }))
        : Object.entries(
            (plain["measurements"] ?? {}) as Record<string, number>,
          ).map(([key, value]) => ({ key, label: key, value }));

    return {
      _id: String(doc._id),
      userId: String(plain["customerId"]),
      countryId: String(plain["countryId"]),
      garmentType: (plain["garmentType"] as string | null) ?? null,
      garmentLabel: (plain["garmentLabel"] as string | null) ?? null,
      measurements,
      notes: (plain["notes"] as string | null) ?? null,
      createdAt: plain["createdAt"] as Date,
      updatedAt: plain["updatedAt"] as Date,
    };
  }

  // ─── Upsert ────────────────────────────────────────────────────────────────

  /**
   * Create or update the caller's profile for (countryId, garmentType).
   *
   * Accepts the storefront array shape via `dto.fields`. A legacy plain-map
   * body is also honoured through `dto.measurements` when `fields` is absent.
   */
  async upsertProfile(
    customerId: string,
    dto: UpsertMeasurementProfileDto,
  ): Promise<SerializedProfile> {
    // Normalise the incoming measurements into { key, label, value } entries.
    let entries: { key: string; label: string; value: number }[];

    if (dto.fields && dto.fields.length > 0) {
      entries = dto.fields.map((f) => ({
        key: f.key,
        label: f.label,
        value: f.value,
      }));
    } else if (dto.measurements && Object.keys(dto.measurements).length > 0) {
      entries = Object.entries(dto.measurements).map(([key, value]) => ({
        key,
        label: key,
        value,
      }));
    } else {
      entries = [];
    }

    // Reject duplicate keys up front — mirrors storefront validation.
    const keys = entries.map((e) => e.key.toLowerCase());
    const dup = keys.find((k, i) => keys.indexOf(k) !== i);
    if (dup) {
      throw new NotFoundException({
        code: ErrorCode.VALIDATION_ERROR,
        message: `Duplicate measurement key "${dup}"`,
      });
    }

    const derivedMap: Record<string, number> = {};
    for (const e of entries) derivedMap[e.key] = e.value;

    const garmentType = dto.garmentType ?? "general";

    const doc = await this.profileModel
      .findOneAndUpdate(
        {
          customerId: new Types.ObjectId(customerId),
          countryId: new Types.ObjectId(dto.countryId),
          garmentType,
        },
        {
          $set: {
            fields: entries,
            measurements: new Map(Object.entries(derivedMap)),
            garmentType,
            garmentLabel: dto.garmentLabel ?? null,
            notes: dto.notes ?? null,
          },
        },
        { upsert: true, new: true },
      )
      .exec();

    if (!doc) throw new NotFoundException("Profile not found after upsert");
    return this.serialize(doc);
  }

  // ─── Reads ─────────────────────────────────────────────────────────────────

  /** Get the caller's profile for a country (+optional garment type). Null-safe. */
  async getProfile(
    customerId: string,
    countryId: string,
    garmentType?: string,
  ): Promise<SerializedProfile | null> {
    const filter: Record<string, unknown> = {
      customerId: new Types.ObjectId(customerId),
      countryId: new Types.ObjectId(countryId),
    };
    if (garmentType) filter["garmentType"] = garmentType;

    const doc = await this.profileModel.findOne(filter).exec();
    return doc ? this.serialize(doc) : null;
  }

  /** Staff read — 404s when absent. */
  async getProfileForCustomer(
    customerId: string,
    countryId: string,
    garmentType?: string,
  ): Promise<SerializedProfile> {
    const filter: Record<string, unknown> = {
      customerId: new Types.ObjectId(customerId),
      countryId: new Types.ObjectId(countryId),
    };
    if (garmentType) filter["garmentType"] = garmentType;

    const doc = await this.profileModel.findOne(filter).exec();
    if (!doc) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `No measurement profile found for customer ${customerId} in country ${countryId}`,
      });
    }
    return this.serialize(doc);
  }

  /** All profiles for a customer (all countries, all garment types). */
  async listProfilesForCustomer(
    customerId: string,
  ): Promise<SerializedProfile[]> {
    const docs = await this.profileModel
      .find({ customerId: new Types.ObjectId(customerId) })
      .exec();
    return docs.map((d) => this.serialize(d));
  }

  /** Delete one profile by its id. Only used by the owning customer. */
  async deleteProfile(profileId: string, customerId: string): Promise<void> {
    const res = await this.profileModel
      .deleteOne({
        _id: new Types.ObjectId(profileId),
        customerId: new Types.ObjectId(customerId),
      })
      .exec();
    if (res.deletedCount === 0) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: "Measurement profile not found",
      });
    }
  }
}
