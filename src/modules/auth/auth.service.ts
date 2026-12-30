import {
  Injectable,
  UnauthorizedException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import { Model, Types } from "mongoose";
import * as bcrypt from "bcrypt";
import { v4 as uuidv4 } from "uuid";
import { User, UserDocument, UserRole } from "./schemas/user.schema";
import { AuditService } from "../../core/audit/audit.service";
import { ErrorCode } from "../../shared/types/error-codes";
import {
  JwtPayload,
  ScopeContext,
} from "../../shared/types/scope-context.types";
import { RegisterDto } from "./dto/register.dto";
import { LoginDto } from "./dto/login.dto";
import { CreateAdminUserDto } from "./dto/create-admin-user.dto";
import { UpdateProfileDto } from "./dto/update-profile.dto";
import { TotpService } from "./totp.service";

const BCRYPT_ROUNDS = 12;
const REFRESH_EXPIRY_DAYS = 30;

@Injectable()
export class AuthService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly auditService: AuditService,
    private readonly totpService: TotpService,
  ) {}

  // ─── Self-registration (customer role only) ───────────────────────────

  async register(
    dto: RegisterDto,
  ): Promise<Omit<UserDocument, "passwordHash">> {
    const existing = await this.userModel
      .findOne({ email: dto.email.toLowerCase() })
      .exec();
    if (existing) {
      throw new ConflictException({
        code: ErrorCode.CONFLICT,
        message: "Email already in use",
      });
    }

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    const user = await this.userModel.create({
      email: dto.email.toLowerCase(),
      passwordHash,
      firstName: dto.firstName,
      lastName: dto.lastName,
      roles: [{ role: "customer", scopeType: "company", scopeId: null }],
    });

    // Return user without sensitive fields
    return this.userModel.findById(user._id).exec() as Promise<UserDocument>;
  }

  // ─── Admin user creation (super_admin or authorised country_manager) ──

  async createAdminUser(
    dto: CreateAdminUserDto,
    actorId: string,
    ctx?: ScopeContext,
  ): Promise<Omit<UserDocument, "passwordHash">> {
    const existing = await this.userModel
      .findOne({ email: dto.email.toLowerCase() })
      .exec();
    if (existing) {
      throw new ConflictException({
        code: ErrorCode.CONFLICT,
        message: "Email already in use",
      });
    }

    // Auto-populate scopeId for company-scoped roles when the caller belongs
    // to a specific company (prevents the new user from having scopeId: null
    // which makes them invisible in the scoped listUsers query).
    const companyId =
      ctx?.companyId && ctx.companyId !== "global" ? ctx.companyId : undefined;

    const roles = (dto.roles ?? []).map((r) => {
      if (r.scopeType === "company" && !r.scopeId && companyId) {
        return { ...r, scopeId: companyId };
      }
      return r;
    });

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    const user = await this.userModel.create({
      email: dto.email.toLowerCase(),
      passwordHash,
      firstName: dto.firstName,
      lastName: dto.lastName,
      roles,
    });

    this.auditService.enqueue({
      entity: "User",
      entityId: String(user._id),
      action: "role_assigned",
      actorId,
      after: { roles: dto.roles },
    });

    return this.userModel.findById(user._id).exec() as Promise<UserDocument>;
  }

  // ─── Login ────────────────────────────────────────────────────────────

  async login(
    dto: LoginDto,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const user = await this.userModel
      .findOne({ email: dto.email.toLowerCase() })
      .select("+passwordHash +totpSecret +refreshTokens")
      .exec();

    if (!user) {
      throw new UnauthorizedException({
        code: ErrorCode.UNAUTHORIZED,
        message: "Invalid credentials",
      });
    }

    if (user.status === "disabled") {
      throw new UnauthorizedException({
        code: ErrorCode.UNAUTHORIZED,
        message: "Account disabled",
      });
    }

    const valid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedException({
        code: ErrorCode.UNAUTHORIZED,
        message: "Invalid credentials",
      });
    }

    // Privileged roles require TOTP
    const roleValues = user.roles.map((r) => r.role);
    const needsTotp =
      roleValues.includes("super_admin") ||
      roleValues.includes("country_manager");

    if (needsTotp && !user.totpEnabled) {
      throw new ForbiddenException({
        code: ErrorCode.TOTP_SETUP_REQUIRED,
        message: "2FA setup is required before login for this role",
      });
    }

    if (needsTotp && user.totpEnabled) {
      if (!dto.totpCode) {
        throw new UnauthorizedException({
          code: ErrorCode.UNAUTHORIZED,
          message: "TOTP code required",
        });
      }
      const ok = this.totpService.verify(user.totpSecret!, dto.totpCode);
      if (!ok) {
        throw new UnauthorizedException({
          code: ErrorCode.UNAUTHORIZED,
          message: "Invalid TOTP code",
        });
      }
    }

    return this.issueTokens(user);
  }

  // ─── Refresh token rotation with replay detection ─────────────────────

  async refreshTokens(
    rawToken: string,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    // Decode without verification to find the user
    let decoded: { sub?: string } | null = null;
    try {
      decoded = this.jwtService.decode<{ sub?: string }>(rawToken);
    } catch {
      throw new UnauthorizedException({
        code: ErrorCode.UNAUTHORIZED,
        message: "Invalid refresh token",
      });
    }

    if (!decoded?.sub) {
      throw new UnauthorizedException({
        code: ErrorCode.UNAUTHORIZED,
        message: "Invalid refresh token",
      });
    }

    const user = await this.userModel
      .findById(decoded.sub)
      .select("+refreshTokens")
      .exec();

    if (!user) {
      throw new UnauthorizedException({
        code: ErrorCode.UNAUTHORIZED,
        message: "Invalid refresh token",
      });
    }

    const now = new Date();

    // Try to find any matching token (expired or not) to detect replay
    let matchIdx = -1;
    let isExpired = false;

    for (let i = 0; i < user.refreshTokens.length; i++) {
      const entry = user.refreshTokens[i];
      if (!entry) continue;
      const match = await bcrypt.compare(rawToken, entry.tokenHash);
      if (match) {
        matchIdx = i;
        isExpired = entry.expiresAt < now;
        break;
      }
    }

    if (matchIdx === -1) {
      // No matching token found — this is a replay of a previously rotated token
      // Invalidate ALL tokens for this user as a security measure
      user.refreshTokens = [];
      await user.save();
      throw new UnauthorizedException({
        code: ErrorCode.UNAUTHORIZED,
        message: "Refresh token reuse detected — all sessions invalidated",
      });
    }

    if (isExpired) {
      // Token matched but is expired — remove it and reject
      user.refreshTokens.splice(matchIdx, 1);
      await user.save();
      throw new UnauthorizedException({
        code: ErrorCode.UNAUTHORIZED,
        message: "Refresh token has expired",
      });
    }

    // Valid token — rotate: remove old, issue new
    user.refreshTokens.splice(matchIdx, 1);
    return this.issueTokens(user);
  }

  // ─── Logout ───────────────────────────────────────────────────────────

  async logout(userId: string, rawToken: string): Promise<void> {
    const user = await this.userModel
      .findById(userId)
      .select("+refreshTokens")
      .exec();
    if (!user) return;

    for (let i = 0; i < user.refreshTokens.length; i++) {
      const entry = user.refreshTokens[i];
      if (!entry) continue;
      const match = await bcrypt.compare(rawToken, entry.tokenHash);
      if (match) {
        user.refreshTokens.splice(i, 1);
        break;
      }
    }

    await user.save();
  }

  // ─── Role assignment ──────────────────────────────────────────────────

  async assignRoles(
    targetUserId: string,
    roles: UserRole[],
    actorId: string,
  ): Promise<UserDocument> {
    const before = await this.userModel.findById(targetUserId).exec();
    if (!before) throw new NotFoundException("User not found");

    const user = await this.userModel
      .findByIdAndUpdate(targetUserId, { $set: { roles } }, { new: true })
      .exec();

    if (!user) throw new NotFoundException("User not found");

    this.auditService.enqueue({
      entity: "User",
      entityId: targetUserId,
      action: "role_assigned",
      actorId,
      before: { roles: before.roles },
      after: { roles },
    });

    return user;
  }

  // ─── Guest token generation ───────────────────────────────────────────

  async generateGuestToken(
    orderId: string,
  ): Promise<{ rawToken: string; signedJwt: string }> {
    const rawToken = uuidv4();
    const signedJwt = await this.jwtService.signAsync(
      {
        sub: orderId,
        guestToken: rawToken,
        type: "guest",
      } as unknown as JwtPayload,
      {
        secret: this.configService.get<string>("jwtSecret"),
        expiresIn: "7d",
      },
    );
    return { rawToken, signedJwt };
  }

  // ─── Internal helpers ─────────────────────────────────────────────────

  private async issueTokens(
    user: UserDocument,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const storeIds = user.roles
      .filter((r) => r.scopeType === "store" && r.scopeId)
      .map((r) => String(r.scopeId));
    const countryIds = user.roles
      .filter((r) => r.scopeType === "country" && r.scopeId)
      .map((r) => String(r.scopeId));
    // Determine companyId: use first company-scoped role, fallback to 'global'
    const companyRole = user.roles.find((r) => r.scopeType === "company");
    const companyId = companyRole?.scopeId
      ? String(companyRole.scopeId)
      : "global";

    const payload: JwtPayload = {
      sub: String(user._id),
      companyId,
      countryIds,
      storeIds,
      roles: user.roles.map((r) => r.role),
      type: "access",
    };

    const jwtSecret = this.configService.get<string>("jwtSecret") as string;

    const accessToken = await this.jwtService.signAsync(payload, {
      secret: jwtSecret,
      expiresIn: "15m",
    });

    // Generate refresh token — a raw UUID signed as a JWT so we can decode the sub later
    const rawRefresh = uuidv4();
    const refreshPayload = { sub: String(user._id), type: "refresh" };
    const signedRefresh = await this.jwtService.signAsync(refreshPayload, {
      secret: jwtSecret,
      expiresIn: `${REFRESH_EXPIRY_DAYS}d`,
    });

    // We store the hash of the SIGNED JWT (the actual token the client receives)
    const tokenHash = await bcrypt.hash(signedRefresh, BCRYPT_ROUNDS);
    const expiresAt = new Date(
      Date.now() + REFRESH_EXPIRY_DAYS * 24 * 60 * 60 * 1000,
    );

    user.refreshTokens.push({ tokenHash, expiresAt });
    await user.save();

    // rawRefresh is returned to the client but we also need the signed version
    // The client presents the signedRefresh; we match it against the hash
    void rawRefresh; // rawRefresh UUID is embedded in signedRefresh payload
    return { accessToken, refreshToken: signedRefresh };
  }

  // ─── Wholesale flag ───────────────────────────────────────────────────

  /**
   * Set or clear the isWholesale flag on a user.
   * Only super_admin or country_manager may call this.
   * Requirements: 47.2
   */
  async setWholesaleFlag(
    userId: string,
    isWholesale: boolean,
    actorId: string,
  ): Promise<UserDocument> {
    const before = await this.userModel.findById(userId).exec();
    if (!before) throw new NotFoundException("User not found");

    const user = await this.userModel
      .findByIdAndUpdate(userId, { $set: { isWholesale } }, { new: true })
      .exec();

    if (!user) throw new NotFoundException("User not found");

    this.auditService.enqueue({
      entity: "User",
      entityId: userId,
      action: "wholesale_flag_changed",
      actorId,
      before: { isWholesale: before.isWholesale },
      after: { isWholesale },
    });

    return user;
  }

  // ─── Customer profile ─────────────────────────────────────────────────

  /**
   * Returns the authenticated user's own profile without sensitive fields.
   */
  async getProfile(userId: string): Promise<UserDocument> {
    const user = await this.userModel.findById(userId).exec();
    if (!user) throw new NotFoundException("User not found");
    return user;
  }

  /**
   * Update the authenticated user's firstName, lastName, or password.
   * Password change requires currentPassword to be supplied and correct.
   */
  async updateProfile(
    userId: string,
    dto: UpdateProfileDto,
  ): Promise<UserDocument> {
    const user = await this.userModel
      .findById(userId)
      .select("+passwordHash")
      .exec();
    if (!user) throw new NotFoundException("User not found");

    const updates: Record<string, unknown> = {};

    if (dto.firstName !== undefined) updates["firstName"] = dto.firstName;
    if (dto.lastName !== undefined) updates["lastName"] = dto.lastName;

    if (dto.newPassword !== undefined) {
      if (!dto.currentPassword) {
        throw new BadRequestException({
          code: ErrorCode.VALIDATION_ERROR,
          message: "currentPassword is required to change your password",
        });
      }
      const valid = await bcrypt.compare(
        dto.currentPassword,
        user.passwordHash,
      );
      if (!valid) {
        throw new UnauthorizedException({
          code: ErrorCode.UNAUTHORIZED,
          message: "Current password is incorrect",
        });
      }
      updates["passwordHash"] = await bcrypt.hash(
        dto.newPassword,
        BCRYPT_ROUNDS,
      );
    }

    if (Object.keys(updates).length === 0) return user;

    const updated = await this.userModel
      .findByIdAndUpdate(userId, { $set: updates }, { new: true })
      .exec();
    if (!updated) throw new NotFoundException("User not found");
    return updated;
  }

  // ─── Staff user listing ───────────────────────────────────────────────

  /**
   * List users visible to the caller (scoped to their companyId).
   */
  async listUsers(
    ctx: ScopeContext,
    opts: { role?: string; status?: string; limit: number; skip: number },
  ): Promise<UserDocument[]> {
    const filter: Record<string, unknown> = {};

    // roles[].scopeId is schema-Mixed, so callers persist it inconsistently:
    // seeded staff carry BSON ObjectIds while role-assignment writes plain
    // strings. Match BOTH representations, and widen the span beyond company
    // scope to the caller's country/store scopes so country/store-scoped
    // staff are visible too. super_admin sees every user.
    const isSuperAdmin = ctx.roles.includes("super_admin");
    if (!isSuperAdmin && ctx.companyId && ctx.companyId !== "global") {
      const spanIds = [
        ctx.companyId,
        ...ctx.countryIds,
        ...ctx.storeIds,
      ].filter((id) => Boolean(id));
      const validObjectIds = spanIds.filter((id) => Types.ObjectId.isValid(id));
      filter["roles.scopeId"] = {
        $in: [
          ...spanIds,
          ...validObjectIds.map((id) => new Types.ObjectId(id)),
        ],
      };
    }

    if (opts.role) {
      filter["roles.role"] = opts.role;
    }

    if (opts.status) {
      filter["status"] = opts.status;
    }

    const limit = Math.min(Math.max(1, opts.limit), 100);
    const skip = Math.max(0, opts.skip);

    return this.userModel.find(filter).skip(skip).limit(limit).exec();
  }

  /**
   * Returns a single user by ID for staff read access.
   */
  async getUserById(userId: string): Promise<UserDocument> {
    const user = await this.userModel.findById(userId).exec();
    if (!user) throw new NotFoundException("User not found");
    return user;
  }
}
