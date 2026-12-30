import {
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Post,
  UseGuards,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";

import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { RolesGuard } from "../auth/guards/roles.guard";
import { ScopeGuard } from "../../core/scope/scope.guard";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { ErrorCode } from "../../shared/types/error-codes";
import {
  ConsentRecord,
  ConsentRecordDocument,
} from "./schemas/consent-record.schema";
import { User, UserDocument } from "../auth/schemas/user.schema";

/** Shape returned by both consent endpoints. */
export interface ConsentResponse {
  status: "opted_in" | "opted_out";
  email: string;
}

/**
 * ConsentController — authenticated marketing consent management (Task 27.2).
 *
 * Routes (global prefix adds `/api/v1`):
 *   POST   /notifications/consent  → opt in  (upsert ConsentRecord, marketingConsent = true)
 *   DELETE /notifications/consent  → opt out (update ConsentRecord, marketingConsent = false, revokedAt = now)
 *
 * Both routes require an authenticated caller via JwtAuthGuard + ScopeGuard.
 * The `userId` is taken from ScopeContext (populated by ScopeGuard from the JWT).
 * The email address returned in the response is resolved from the User document.
 *
 * Upsert key: `{ userId }` — one ConsentRecord per registered user.
 *
 * Validates: Requirements 36.4, 36.5
 */
@Controller("notifications")
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class ConsentController {
  constructor(
    @InjectModel(ConsentRecord.name)
    private readonly consentRecordModel: Model<ConsentRecordDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {}

  /**
   * POST /api/v1/notifications/consent
   *
   * Opt the authenticated user in to marketing emails (Requirement 36.4 / 36.5).
   * Upserts a ConsentRecord with `marketingConsent = true` and clears `revokedAt`.
   * Returns HTTP 200 `{ status: 'opted_in', email }`.
   */
  @Post("consent")
  @HttpCode(HttpStatus.OK)
  async optIn(@CurrentUser() ctx: ScopeContext): Promise<ConsentResponse> {
    const email = await this.resolveEmail(ctx.userId);

    await this.consentRecordModel
      .updateOne(
        { userId: new Types.ObjectId(ctx.userId) },
        {
          $set: {
            marketingConsent: true,
            revokedAt: null,
            source: "preference_centre",
            consentedAt: new Date(),
          },
          $setOnInsert: {
            guestEmail: null,
          },
        },
        { upsert: true },
      )
      .exec();

    return { status: "opted_in", email };
  }

  /**
   * DELETE /api/v1/notifications/consent
   *
   * Opt the authenticated user out of marketing emails (Requirement 36.5).
   * Sets `marketingConsent = false` and stamps `revokedAt = now`.
   * If no ConsentRecord exists, creates one representing a revoked state.
   * Returns HTTP 200 `{ status: 'opted_out', email }`.
   */
  @Delete("consent")
  @HttpCode(HttpStatus.OK)
  async optOut(@CurrentUser() ctx: ScopeContext): Promise<ConsentResponse> {
    const email = await this.resolveEmail(ctx.userId);

    await this.consentRecordModel
      .updateOne(
        { userId: new Types.ObjectId(ctx.userId) },
        {
          $set: {
            marketingConsent: false,
            revokedAt: new Date(),
          },
          $setOnInsert: {
            guestEmail: null,
            source: "preference_centre",
            consentedAt: new Date(),
          },
        },
        { upsert: true },
      )
      .exec();

    return { status: "opted_out", email };
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  /**
   * Resolves the email address for `userId` from the User collection.
   * Throws HTTP 404 if the user record is not found.
   */
  private async resolveEmail(userId: string): Promise<string> {
    const user = await this.userModel.findById(userId).select("email").exec();

    if (!user) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: "User not found",
      });
    }

    return user.email;
  }
}
