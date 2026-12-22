/**
 * Property tests for guest checkout token behaviour.
 *
 * Property 17: Guest JWTs Allow Only Read Access
 *   A guest JWT issued by AuthService MUST be accepted by GuestJwtGuard for
 *   GET requests and MUST be rejected (HTTP 403) for any mutating HTTP method.
 *   Validates: Requirements 13.3
 *
 * Property 18: Guest Checkout Token Structure
 *   AuthService.generateGuestToken() MUST produce:
 *     - a rawToken that is a valid UUID v4
 *     - a signedJwt that decodes to { sub: orderId, guestToken: rawToken, type: 'guest' }
 *   Validates: Requirements 13.3, 13.5
 */

// Mock @nestjs/jwt before any imports that transitively load it,
// because its ESM-only dist fails under ts-jest's CJS transform.
jest.mock("@nestjs/jwt", () => ({
  JwtService: class MockJwtService {
    async signAsync(payload: Record<string, unknown>) {
      // Encode payload into a deterministic fake JWT for testing
      return `signed:${JSON.stringify(payload)}`;
    }
    async verifyAsync(token: string, _opts?: unknown) {
      if (!token.startsWith("signed:")) throw new Error("Invalid token");
      const json = token.slice("signed:".length);
      return JSON.parse(json) as Record<string, unknown>;
    }
    decode(token: string) {
      if (!token.startsWith("signed:")) return null;
      const json = token.slice("signed:".length);
      try {
        return JSON.parse(json) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
  },
  JwtModule: { register: jest.fn(), registerAsync: jest.fn() },
}));

// Mock otplib (ESM-only, cannot be transformed under ts-jest/CJS)
jest.mock("otplib", () => ({
  generateSecret: jest.fn().mockReturnValue("MOCKSECRET"),
  generateURI: jest.fn().mockReturnValue("otpauth://totp/Labi:user?secret=MOCKSECRET"),
  verifySync: jest.fn().mockReturnValue({ valid: false }),
}));

import { Test, TestingModule } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from "@nestjs/common";
import { AuthService } from "../auth.service";
import { TotpService } from "../totp.service";
import { User } from "../schemas/user.schema";
import { AuditService } from "../../../core/audit/audit.service";
import { GuestJwtGuard } from "../guards/guest-jwt.guard";

jest.mock("bcrypt", () => ({
  hash: jest.fn().mockImplementation(async (val: string) => `bcrypt:${val}`),
  compare: jest.fn().mockImplementation(async (val: string, hash: string) => hash === `bcrypt:${val}`),
}));

// UUID v4 regex
const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// ─── Helper: build an ExecutionContext mock ───────────────────────────────────

function makeCtx(method: string, token: string | null): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        method,
        headers: token ? { authorization: `Bearer ${token}` } : {},
        query: {},
      }),
    }),
  } as unknown as ExecutionContext;
}

// ─── Shared module setup ──────────────────────────────────────────────────────

async function buildModules(): Promise<{
  authService: AuthService;
  guestGuard: GuestJwtGuard;
}> {
  const userModelMock = {
    findOne: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    create: jest.fn(),
    findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    findByIdAndUpdate: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
  };

  const jwtServiceInstance = new (jest.requireMock("@nestjs/jwt").JwtService)();

  const module: TestingModule = await Test.createTestingModule({
    providers: [
      AuthService,
      TotpService,
      { provide: getModelToken(User.name), useValue: userModelMock },
      { provide: JwtService, useValue: jwtServiceInstance },
      {
        provide: ConfigService,
        useValue: { get: jest.fn().mockReturnValue("test-secret") },
      },
      { provide: AuditService, useValue: { enqueue: jest.fn() } },
      GuestJwtGuard,
    ],
  }).compile();

  return {
    authService: module.get<AuthService>(AuthService),
    guestGuard: module.get<GuestJwtGuard>(GuestJwtGuard),
  };
}

// ─── Property 17: Guest JWTs Allow Only Read Access ──────────────────────────

describe("Property 17 — Guest JWTs Allow Only Read Access", () => {
  /**
   * A valid guest JWT must be accepted for GET requests and rejected for all
   * mutating methods (POST, PATCH, PUT, DELETE).
   * Validates: Requirements 13.3
   */

  let authService: AuthService;
  let guestGuard: GuestJwtGuard;
  let guestJwt: string;
  const orderId = "order-abc-123";

  beforeAll(async () => {
    ({ authService, guestGuard } = await buildModules());
    const result = await authService.generateGuestToken(orderId);
    guestJwt = result.signedJwt;
  });

  it("GET request with valid guest JWT is allowed (guard returns true)", async () => {
    const ctx = makeCtx("GET", guestJwt);
    await expect(guestGuard.canActivate(ctx)).resolves.toBe(true);
  });

  it("POST request with valid guest JWT throws ForbiddenException (HTTP 403)", async () => {
    const ctx = makeCtx("POST", guestJwt);
    await expect(guestGuard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });

  it("PATCH request with valid guest JWT throws ForbiddenException (HTTP 403)", async () => {
    const ctx = makeCtx("PATCH", guestJwt);
    await expect(guestGuard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });

  it("PUT request with valid guest JWT throws ForbiddenException (HTTP 403)", async () => {
    const ctx = makeCtx("PUT", guestJwt);
    await expect(guestGuard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });

  it("DELETE request with valid guest JWT throws ForbiddenException (HTTP 403)", async () => {
    const ctx = makeCtx("DELETE", guestJwt);
    await expect(guestGuard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });

  it("missing token throws UnauthorizedException", async () => {
    const ctx = makeCtx("GET", null);
    await expect(guestGuard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it("non-guest token type throws UnauthorizedException", async () => {
    // Simulate an access token accidentally sent to a guest-token-protected route
    const jwtSvc = new (jest.requireMock("@nestjs/jwt").JwtService)();
    const accessToken: string = await jwtSvc.signAsync({
      sub: "user-1",
      type: "access",
      roles: ["customer"],
    });
    const ctx = makeCtx("GET", accessToken);
    await expect(guestGuard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it("ForbiddenException message describes read-only restriction", async () => {
    const ctx = makeCtx("POST", guestJwt);
    let caughtError: ForbiddenException | undefined;
    try {
      await guestGuard.canActivate(ctx);
    } catch (err) {
      caughtError = err as ForbiddenException;
    }
    expect(caughtError).toBeDefined();
    const response = caughtError!.getResponse() as { message: string };
    expect(response.message).toMatch(/read-only/i);
  });

  it("GuestJwtGuard attaches guestUser with orderId and guestToken to the request", async () => {
    const request: Record<string, unknown> = {
      method: "GET",
      headers: { authorization: `Bearer ${guestJwt}` },
      query: {},
    };
    const ctx = {
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;

    await guestGuard.canActivate(ctx);

    expect(request["guestUser"]).toBeDefined();
    const guestUser = request["guestUser"] as { orderId: string; guestToken: string };
    expect(guestUser.orderId).toBe(orderId);
    expect(typeof guestUser.guestToken).toBe("string");
  });
});

// ─── Property 18: Guest Checkout Token Structure ─────────────────────────────

describe("Property 18 — Guest Checkout Token Structure", () => {
  /**
   * AuthService.generateGuestToken() MUST:
   *   - return a rawToken that is a valid UUID v4
   *   - return a signedJwt that decodes to { sub: orderId, guestToken: rawToken, type: 'guest' }
   * Validates: Requirements 13.3, 13.5
   */

  let authService: AuthService;

  beforeAll(async () => {
    ({ authService } = await buildModules());
  });

  it("rawToken is a valid UUID v4", async () => {
    const { rawToken } = await authService.generateGuestToken("order-1");
    expect(rawToken).toMatch(UUID_V4_REGEX);
  });

  it("signedJwt decodes to payload with type=guest", async () => {
    const { signedJwt } = await authService.generateGuestToken("order-1");
    const jwtSvc = new (jest.requireMock("@nestjs/jwt").JwtService)();
    const decoded = jwtSvc.decode(signedJwt) as Record<string, unknown>;
    expect(decoded["type"]).toBe("guest");
  });

  it("signedJwt contains sub equal to the orderId argument", async () => {
    const orderId = "order-xyz-789";
    const { signedJwt } = await authService.generateGuestToken(orderId);
    const jwtSvc = new (jest.requireMock("@nestjs/jwt").JwtService)();
    const decoded = jwtSvc.decode(signedJwt) as Record<string, unknown>;
    expect(decoded["sub"]).toBe(orderId);
  });

  it("signedJwt contains guestToken field that equals rawToken", async () => {
    const { rawToken, signedJwt } = await authService.generateGuestToken("order-2");
    const jwtSvc = new (jest.requireMock("@nestjs/jwt").JwtService)();
    const decoded = jwtSvc.decode(signedJwt) as Record<string, unknown>;
    expect(decoded["guestToken"]).toBe(rawToken);
  });

  it("each call produces a distinct rawToken (uniqueness)", async () => {
    const results = await Promise.all([
      authService.generateGuestToken("order-a"),
      authService.generateGuestToken("order-b"),
      authService.generateGuestToken("order-c"),
    ]);
    const tokens = results.map((r) => r.rawToken);
    const uniqueTokens = new Set(tokens);
    expect(uniqueTokens.size).toBe(tokens.length);
  });

  it("different orderIds produce JWTs with their respective sub values", async () => {
    const orderIds = ["order-100", "order-200", "order-300"];
    const jwtSvc = new (jest.requireMock("@nestjs/jwt").JwtService)();

    for (const orderId of orderIds) {
      const { signedJwt } = await authService.generateGuestToken(orderId);
      const decoded = jwtSvc.decode(signedJwt) as Record<string, unknown>;
      expect(decoded["sub"]).toBe(orderId);
    }
  });
});
