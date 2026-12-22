// Mock @nestjs/jwt before any imports that transitively load it,
// because its ESM-only dist fails under ts-jest's CJS transform.
jest.mock("@nestjs/jwt", () => ({
  JwtService: class MockJwtService {
    async verifyAsync(_token: string, _opts?: unknown) {
      return {};
    }
  },
  JwtModule: { register: jest.fn() },
}));

import {
  ExecutionContext,
  UnauthorizedException,
  ForbiddenException,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import { GuestJwtGuard } from "./guest-jwt.guard";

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

describe("GuestJwtGuard", () => {
  let guard: GuestJwtGuard;
  const jwtService = { verifyAsync: jest.fn() } as unknown as JwtService;
  const configService = {
    get: jest.fn().mockReturnValue("secret"),
  } as unknown as ConfigService;

  beforeEach(() => {
    guard = new GuestJwtGuard(jwtService, configService);
  });

  it("throws UnauthorizedException when no token", async () => {
    await expect(guard.canActivate(makeCtx("GET", null))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it("allows GET with valid guest token", async () => {
    (jwtService.verifyAsync as jest.Mock).mockResolvedValue({
      type: "guest",
      sub: "order-1",
    });
    expect(await guard.canActivate(makeCtx("GET", "valid"))).toBe(true);
  });

  it("throws ForbiddenException for non-GET with guest token", async () => {
    (jwtService.verifyAsync as jest.Mock).mockResolvedValue({
      type: "guest",
      sub: "order-1",
    });
    await expect(guard.canActivate(makeCtx("POST", "valid"))).rejects.toThrow(
      ForbiddenException,
    );
  });
});
