import {
  Controller,
  Post,
  Patch,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  UnauthorizedException,
  UseGuards,
  HttpStatus as Status,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import { AuthService } from "./auth.service";
import { TotpService } from "./totp.service";
import { RegisterDto } from "./dto/register.dto";
import { LoginDto } from "./dto/login.dto";
import { RefreshDto } from "./dto/refresh.dto";
import { CreateAdminUserDto } from "./dto/create-admin-user.dto";
import { AssignRolesDto } from "./dto/assign-roles.dto";
import { Public } from "../../shared/decorators/public.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { User, UserDocument } from "./schemas/user.schema";
import { RolesGuard } from "./guards/roles.guard";

// Suppress duplicate import warning — both HttpCode and HttpStatus are intentionally imported
void Status;

/**
 * AuthController exposes two distinct route groups:
 *
 *   POST /auth/register        — public, self-registration (customer only)
 *   POST /auth/login           — public
 *   POST /auth/refresh         — public
 *   POST /auth/logout          — requires JWT
 *   POST /auth/totp/setup      — requires JWT
 *   POST /auth/totp/confirm    — requires JWT
 *
 *   POST /users                — admin creates a user with explicit roles
 *   PATCH /users/:id/roles     — admin assigns roles to an existing user
 *
 * The global prefix `/api/v1` is set in main.ts, so the actual URLs become
 * /api/v1/auth/... and /api/v1/users/...
 */
@Controller()
@UseGuards(RolesGuard)
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly totpService: TotpService,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
  ) {}

  // ─── Auth routes (/auth/...) ───────────────────────────────────────────

  @Public()
  @Post("auth/register")
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Public()
  @Post("auth/login")
  @HttpCode(HttpStatus.OK)
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  @Public()
  @Post("auth/refresh")
  @HttpCode(HttpStatus.OK)
  refresh(@Body() dto: RefreshDto) {
    return this.authService.refreshTokens(dto.refreshToken);
  }

  @Post("auth/logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  logout(@Body() dto: RefreshDto, @CurrentUser() ctx: ScopeContext) {
    return this.authService.logout(ctx.userId, dto.refreshToken);
  }

  /**
   * TOTP setup: generates a secret + otpauth URI and stores the secret on the user.
   * Does NOT enable TOTP until the user confirms a valid code.
   */
  @Post("auth/totp/setup")
  async totpSetup(@CurrentUser() ctx: ScopeContext) {
    const { secret, otpauth } = this.totpService.generateSecret();
    await this.userModel
      .findByIdAndUpdate(ctx.userId, { $set: { totpSecret: secret } })
      .exec();
    return { otpauth };
  }

  /**
   * TOTP confirm: verifies the submitted code and enables TOTP on success.
   */
  @Post("auth/totp/confirm")
  @HttpCode(HttpStatus.OK)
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

  // ─── User management routes (/users/...) ──────────────────────────────

  /**
   * Admin creates a user with explicit roles.
   * Only super_admin or country_manager may call this endpoint.
   * Requirements: 9.3
   */
  @Post("users")
  @Roles("super_admin", "country_manager")
  @HttpCode(HttpStatus.CREATED)
  createUser(
    @Body() dto: CreateAdminUserDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.authService.createAdminUser(dto, ctx.userId);
  }

  /**
   * Assign or replace the roles array on an existing user.
   * Only super_admin or country_manager may call this endpoint.
   * Requirements: 9.2, 9.3, 5.5
   */
  @Patch("users/:id/roles")
  @Roles("super_admin", "country_manager")
  assignRoles(
    @Param("id") id: string,
    @Body() dto: AssignRolesDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.authService.assignRoles(id, dto.roles, ctx.userId);
  }

  /**
   * Set or clear the isWholesale flag on a user.
   * Only super_admin or country_manager may call this endpoint.
   * Requirements: 47.3
   */
  @Patch("users/:id/wholesale")
  @Roles("super_admin", "country_manager")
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
