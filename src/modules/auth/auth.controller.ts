import {
  Controller,
  Post,
  Patch,
  Get,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  UnauthorizedException,
  NotFoundException,
  UseGuards,
  HttpStatus as Status,
} from "@nestjs/common";
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiNoContentResponse,
  ApiQuery,
} from "@nestjs/swagger";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import { AuthService } from "./auth.service";
import { TotpService } from "./totp.service";
import { RegisterDto } from "./dto/register.dto";
import { LoginDto } from "./dto/login.dto";
import { RefreshDto } from "./dto/refresh.dto";
import { CreateAdminUserDto } from "./dto/create-admin-user.dto";
import { AssignRolesDto } from "./dto/assign-roles.dto";
import { UpdateProfileDto } from "./dto/update-profile.dto";
import { Public } from "../../shared/decorators/public.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { User, UserDocument } from "./schemas/user.schema";
import { JwtAuthGuard } from "./guards/jwt-auth.guard";
import { RolesGuard } from "./guards/roles.guard";
import { ScopeGuard } from "../../core/scope/scope.guard";

// Suppress duplicate import warning — both HttpCode and HttpStatus are intentionally imported
void Status;

/**
 * AuthController exposes two distinct route groups:
 *
 *   POST  /auth/register        — public, self-registration (customer only)
 *   POST  /auth/login           — public
 *   POST  /auth/refresh         — public
 *   POST  /auth/logout          — requires JWT
 *   POST  /auth/totp/setup      — requires JWT
 *   POST  /auth/totp/confirm    — requires JWT
 *   GET   /auth/me              — authenticated user reads own profile
 *   PATCH /auth/me              — authenticated user updates own profile
 *
 *   POST  /users                — admin creates a user with explicit roles
 *   PATCH /users/:id/roles      — admin assigns roles to an existing user
 *   PATCH /users/:id/wholesale  — admin sets wholesale flag
 *   GET   /users                — store_staff+ lists users
 *   GET   /users/:id            — store_staff+ reads a single user
 *
 * The global prefix `/api/v1` is set in main.ts.
 */
@ApiTags("Auth & Users")
@Controller()
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly totpService: TotpService,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
  ) {}

  // ─── Auth routes (/auth/...) ───────────────────────────────────────────

  @Public()
  @Post("auth/register")
  @ApiOperation({ summary: "Register a new customer account" })
  @ApiCreatedResponse({ description: "User created" })
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Public()
  @Post("auth/login")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Login and receive access + refresh tokens" })
  @ApiOkResponse({ description: "Tokens issued" })
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  @Public()
  @Post("auth/refresh")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Rotate refresh token" })
  @ApiOkResponse({ description: "New tokens issued" })
  refresh(@Body() dto: RefreshDto) {
    return this.authService.refreshTokens(dto.refreshToken);
  }

  @Post("auth/logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Logout and invalidate refresh token" })
  @ApiNoContentResponse({ description: "Logged out" })
  logout(@Body() dto: RefreshDto, @CurrentUser() ctx: ScopeContext) {
    return this.authService.logout(ctx.userId, dto.refreshToken);
  }

  @Post("auth/totp/setup")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Generate TOTP secret — returns otpauth URI" })
  async totpSetup(@CurrentUser() ctx: ScopeContext) {
    const { secret, otpauth } = this.totpService.generateSecret();
    await this.userModel
      .findByIdAndUpdate(ctx.userId, { $set: { totpSecret: secret } })
      .exec();
    return { otpauth };
  }

  @Post("auth/totp/confirm")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Verify TOTP code and enable 2FA" })
  @ApiOkResponse({ description: "TOTP enabled" })
  async totpConfirm(
    @Body("code") code: string,
    @CurrentUser() ctx: ScopeContext,
  ) {
    const user = await this.userModel
      .findById(ctx.userId)
      .select("+totpSecret")
      .exec();
    if (!user?.totpSecret) {
      throw new UnauthorizedException(
        "TOTP has not been set up for this account",
      );
    }
    const valid = this.totpService.verify(user.totpSecret, code);
    if (!valid) {
      throw new UnauthorizedException("Invalid TOTP code");
    }
    await this.userModel
      .findByIdAndUpdate(ctx.userId, { $set: { totpEnabled: true } })
      .exec();
    return { totpEnabled: true };
  }

  // ─── Customer profile (/auth/me) ───────────────────────────────────────

  /**
   * GET /api/v1/auth/me
   * Returns the authenticated user's own profile (no password hash).
   */
  @Get("auth/me")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Get own profile" })
  @ApiOkResponse({ description: "Profile data" })
  getProfile(@CurrentUser() ctx: ScopeContext | null) {
    if (!ctx) {
      throw new UnauthorizedException({
        code: "UNAUTHORIZED",
        message:
          "No authentication context — ensure Authorization: Bearer <token> header is present",
      });
    }
    return this.authService.getProfile(ctx.userId);
  }

  /**
   * PATCH /api/v1/auth/me
   * Update firstName, lastName, or password (requires currentPassword).
   */
  @Patch("auth/me")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Update own profile" })
  @ApiOkResponse({ description: "Updated profile" })
  updateProfile(
    @Body() dto: UpdateProfileDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.authService.updateProfile(ctx.userId, dto);
  }

  // ─── User management routes (/users/...) ──────────────────────────────

  /**
   * POST /api/v1/users
   * Admin creates a user with explicit roles.
   */
  @Post("users")
  @Roles("super_admin", "country_manager")
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Admin: create user with roles" })
  @ApiCreatedResponse({ description: "User created" })
  createUser(
    @Body() dto: CreateAdminUserDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.authService.createAdminUser(dto, ctx.userId, ctx);
  }

  /**
   * GET /api/v1/users
   * store_staff+ lists users, filterable by role, status, countryId.
   */
  @Get("users")
  @Roles(
    "super_admin",
    "country_manager",
    "store_manager",
    "store_staff",
    "finance",
    "tailor",
  )
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "List users (staff view)" })
  @ApiQuery({ name: "role", required: false })
  @ApiQuery({ name: "status", required: false, enum: ["active", "disabled"] })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "skip", required: false, type: Number })
  listUsers(
    @CurrentUser() ctx: ScopeContext,
    @Query("role") role?: string,
    @Query("status") status?: string,
    @Query("limit") limit?: string,
    @Query("skip") skip?: string,
  ) {
    return this.authService.listUsers(ctx, {
      role,
      status,
      limit: limit ? parseInt(limit, 10) : 20,
      skip: skip ? parseInt(skip, 10) : 0,
    });
  }

  /**
   * GET /api/v1/users/:id
   * store_staff+ reads a single user.
   */
  @Get("users/:id")
  @Roles(
    "super_admin",
    "country_manager",
    "store_manager",
    "store_staff",
    "finance",
    "tailor",
  )
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Get user by ID (staff view)" })
  getUser(@Param("id") id: string) {
    return this.authService.getUserById(id);
  }

  /**
   * PATCH /api/v1/users/:id/roles
   * Assign or replace roles on an existing user.
   */
  @Patch("users/:id/roles")
  @Roles("super_admin", "country_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Assign roles to a user" })
  assignRoles(
    @Param("id") id: string,
    @Body() dto: AssignRolesDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.authService.assignRoles(id, dto.roles, ctx.userId);
  }

  /**
   * POST /api/v1/users/:id/totp/reset
   * super_admin generates a fresh TOTP secret for a target user and returns
   * the otpauth URI so the admin can display a QR code for them to scan.
   * Resets totpEnabled to false until the user confirms the new secret.
   */
  @Post("users/:id/totp/reset")
  @Roles("super_admin")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Admin: reset TOTP for a user (super_admin only)" })
  @ApiOkResponse({ description: "New TOTP secret generated" })
  async resetUserTotp(@Param("id") id: string) {
    const { secret, otpauth } = this.totpService.generateSecret();
    const user = await this.userModel
      .findByIdAndUpdate(
        id,
        { $set: { totpSecret: secret, totpEnabled: false } },
        { new: true },
      )
      .exec();
    if (!user) {
      throw new NotFoundException("User not found");
    }
    return { otpauth };
  }

  /**
   * PATCH /api/v1/users/:id/wholesale
   * Set or clear the isWholesale flag on a user.
   */
  @Patch("users/:id/wholesale")
  @Roles("super_admin", "country_manager")
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Set wholesale flag on a user" })
  setWholesale(
    @Param("id") id: string,
    @Body() dto: { isWholesale: boolean },
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.authService.setWholesaleFlag(
      id,
      Boolean(dto.isWholesale),
      ctx.userId,
    );
  }
}
