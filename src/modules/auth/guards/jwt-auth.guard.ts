import {
  ExecutionContext,
  Injectable,
  Logger,
  OnModuleInit,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthGuard } from "@nestjs/passport";
import { IS_PUBLIC_KEY } from "../../../shared/decorators/public.decorator";

/**
 * JwtAuthGuard wraps Passport's JWT strategy guard.
 *
 * Routes decorated with @Public() skip authentication entirely.
 * All other routes require a valid Bearer JWT in the Authorization header.
 *
 * This guard is registered as a global APP_GUARD in AppModule so that every
 * route is protected by default. ScopeGuard runs after this guard and
 * performs row-level access control using the JWT claims.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard("jwt") implements OnModuleInit {
  private readonly logger = new Logger(JwtAuthGuard.name);

  constructor(private readonly reflector: Reflector) {
    super();
  }

  onModuleInit() {
    if (!this.reflector) {
      this.logger.error("REFLECTOR IS UNDEFINED — DI failed for JwtAuthGuard");
    } else {
      this.logger.log("JwtAuthGuard initialized — reflector OK");
    }
  }

  canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;
    return super.canActivate(context);
  }
}
