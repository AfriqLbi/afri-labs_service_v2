// Mock @nestjs/jwt before any imports that transitively load it,
// because its ESM-only dist fails under ts-jest's CJS transform.
jest.mock("@nestjs/jwt", () => ({
  JwtService: class MockJwtService {
    async verifyAsync(_token: string) {
      return {};
    }
  },
  JwtModule: { register: jest.fn() },
}));

import { ExecutionContext, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import { ScopeGuard } from "./scope.guard";
import { ScopeContextProvider } from "./scope.context";

function makeCtx(token: string | null, isPublic = false): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({
        headers: token ? { authorization: `Bearer ${token}` } : {},
      }),
    }),
  } as unknown as ExecutionContext;
}

describe("ScopeGuard", () => {
  let guard: ScopeGuard;
  let reflector: Reflector;
  let jwtService: JwtService;
  let configService: ConfigService;
  let scopeCtxProvider: ScopeContextProvider;

  beforeEach(() => {
    reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(false),
    } as unknown as Reflector;
    jwtService = { verifyAsync: jest.fn() } as unknown as JwtService;
    configService = {
      get: jest.fn().mockReturnValue("secret"),
    } as unknown as ConfigService;
    scopeCtxProvider = new ScopeContextProvider();
    guard = new ScopeGuard(
      reflector,
      jwtService,
      configService,
      scopeCtxProvider,
    );
  });

  it("allows @Public() routes without a token", async () => {
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue(true);
    expect(await guard.canActivate(makeCtx(null, true))).toBe(true);
  });

  it("allows requests without a token — JwtAuthGuard runs first and rejects protected routes", async () => {
    // ScopeGuard intentionally does not double-reject token-less requests:
    // JwtAuthGuard (global, earlier in the chain) already returns 401 for
    // non-@Public routes, and @Public routes must pass without a scopeContext.
    await expect(guard.canActivate(makeCtx(null))).resolves.toBe(true);
  });

  it("throws UnauthorizedException on invalid token", async () => {
    (jwtService.verifyAsync as jest.Mock).mockRejectedValue(new Error("bad"));
    await expect(guard.canActivate(makeCtx("bad-token"))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it("sets ScopeContext from valid JWT claims", async () => {
    (jwtService.verifyAsync as jest.Mock).mockResolvedValue({
      sub: "u1",
      companyId: "c1",
      countryIds: ["ng"],
      storeIds: ["s1"],
      roles: ["store_manager"],
    });
    expect(await guard.canActivate(makeCtx("good"))).toBe(true);
    expect(scopeCtxProvider.get()?.userId).toBe("u1");
  });

  it("super_admin role is set in context", async () => {
    (jwtService.verifyAsync as jest.Mock).mockResolvedValue({
      sub: "admin",
      companyId: "c1",
      countryIds: [],
      storeIds: [],
      roles: ["super_admin"],
    });
    await guard.canActivate(makeCtx("admin-token"));
    expect(scopeCtxProvider.get()?.roles).toContain("super_admin");
  });
});
