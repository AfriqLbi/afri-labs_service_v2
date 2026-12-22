// Mock @nestjs/jwt before any imports that transitively load it,
// because its ESM-only dist fails under ts-jest's CJS transform.
jest.mock("@nestjs/jwt", () => ({
  JwtService: class MockJwtService {
    async signAsync(_payload: unknown, _opts?: unknown) {
      return "mock-token";
    }
    decode(_token: string) {
      return { sub: "u1" };
    }
  },
  JwtModule: { register: jest.fn() },
}));

// Mock otplib because its ESM dependencies cannot be transformed under ts-jest/CJS.
jest.mock("otplib", () => ({
  generateSecret: jest.fn().mockReturnValue("MOCKSECRET"),
  generateURI: jest
    .fn()
    .mockReturnValue("otpauth://totp/Labi:user?secret=MOCKSECRET&issuer=Labi"),
  verifySync: jest.fn().mockReturnValue({ valid: false }),
}));

import { Test } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import {
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from "@nestjs/common";
import { AuthService } from "./auth.service";
import { TotpService } from "./totp.service";
import { User } from "./schemas/user.schema";
import { AuditService } from "../../core/audit/audit.service";

jest.mock("bcrypt", () => ({
  hash: jest.fn().mockResolvedValue("hashed"),
  compare: jest.fn().mockResolvedValue(true),
}));

describe("AuthService", () => {
  let service: AuthService;
  let userModelMock: Record<string, jest.Mock>;

  beforeEach(async () => {
    const findOneMock = jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) });
    const findByIdMock = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(null),
      }),
      exec: jest.fn().mockResolvedValue(null),
    });
    const createMock = jest.fn();
    const findByIdAndUpdateMock = jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) });

    userModelMock = {
      findOne: findOneMock,
      findById: findByIdMock,
      create: createMock,
      findByIdAndUpdate: findByIdAndUpdateMock,
    };

    const module = await Test.createTestingModule({
      providers: [
        AuthService,
        TotpService,
        { provide: getModelToken(User.name), useValue: userModelMock },
        {
          provide: JwtService,
          useValue: {
            signAsync: jest.fn().mockResolvedValue("token"),
            decode: jest.fn().mockReturnValue({ sub: "u1" }),
          },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue("secret") },
        },
        { provide: AuditService, useValue: { enqueue: jest.fn() } },
      ],
    }).compile();
    service = module.get(AuthService);
  });

  it("register creates user successfully", async () => {
    userModelMock["create"]!.mockResolvedValue({
      _id: "u1",
      email: "test@test.com",
    });
    const result = await service.register({
      email: "test@test.com",
      firstName: "A",
      lastName: "B",
      password: "password123",
    });
    expect(result).toBeDefined();
  });

  it("register throws ConflictException on duplicate email", async () => {
    userModelMock["findOne"]!.mockReturnValue({
      exec: jest.fn().mockResolvedValue({ _id: "existing" }),
    });
    await expect(
      service.register({
        email: "dup@test.com",
        firstName: "A",
        lastName: "B",
        password: "12345678",
      }),
    ).rejects.toThrow(ConflictException);
  });

  it("login throws UnauthorizedException for unknown email", async () => {
    userModelMock["findOne"]!.mockReturnValue({
      select: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(null),
      }),
    });
    await expect(
      service.login({ email: "no@no.com", password: "pass" }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it("login throws ForbiddenException (TOTP_SETUP_REQUIRED) for privileged role without 2FA", async () => {
    userModelMock["findOne"]!.mockReturnValue({
      select: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: "u1",
          email: "admin@test.com",
          status: "active",
          passwordHash: "hashed",
          roles: [
            { role: "super_admin", scopeType: "company", scopeId: "global" },
          ],
          totpEnabled: false,
          totpSecret: null,
          refreshTokens: [],
          save: jest.fn(),
        }),
      }),
    });
    await expect(
      service.login({ email: "admin@test.com", password: "pass" }),
    ).rejects.toThrow(ForbiddenException);
  });
});
