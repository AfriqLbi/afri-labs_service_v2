/**
 * Property tests for the AuthModule.
 *
 * Property 13: Email Uniqueness Is Database-Enforced
 *   For any attempt to insert two User documents with the same email
 *   (case-insensitively normalised to lowercase), the second insert SHALL
 *   fail with a MongoDB duplicate key error.
 *   Validates: Requirements 9.4
 *
 * Property 14: Refresh Token Replay Invalidates All Tokens
 *   For any user whose valid refresh token was issued and subsequently
 *   rotated (and thus invalidated), presenting the old token a second time
 *   SHALL result in HTTP 401 and SHALL cause all remaining refresh tokens
 *   for that user to be removed from the database.
 *   Validates: Requirements 10.5
 */

// Mock @nestjs/jwt before importing anything that transitively imports it.
jest.mock("@nestjs/jwt", () => ({
  JwtService: class MockJwtService {
    async signAsync(payload: Record<string, unknown>) {
      // Return a deterministic token encoding the payload sub so decode works
      return `signed:${JSON.stringify(payload)}`;
    }
    decode(token: string) {
      const json = token.replace(/^signed:/, "");
      try {
        return JSON.parse(json);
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
  generateURI: jest
    .fn()
    .mockReturnValue("otpauth://totp/Labi:user?secret=MOCKSECRET"),
  verifySync: jest.fn().mockReturnValue({ valid: false }),
}));

import { Test, TestingModule } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import { UnauthorizedException } from "@nestjs/common";
import { AuthService } from "./auth.service";
import { TotpService } from "./totp.service";
import { User } from "./schemas/user.schema";
import { AuditService } from "../../core/audit/audit.service";

// bcrypt mock — hash returns a prefixed version; compare checks the prefix
jest.mock("bcrypt", () => ({
  hash: jest.fn().mockImplementation(async (val: string) => `bcrypt:${val}`),
  compare: jest.fn().mockImplementation(async (val: string, hash: string) => {
    return hash === `bcrypt:${val}`;
  }),
}));

// ─── Helpers ──────────────────────────────────────────────────────────────────

function buildUserRecord(overrides: Record<string, unknown> = {}) {
  return {
    _id: "user-id-1",
    email: "test@example.com",
    passwordHash: "bcrypt:password",
    firstName: "Test",
    lastName: "User",
    roles: [{ role: "customer", scopeType: "company", scopeId: null }],
    totpEnabled: false,
    totpSecret: null,
    refreshTokens: [] as Array<{ tokenHash: string; expiresAt: Date }>,
    status: "active",
    save: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

// ─── Test suite ───────────────────────────────────────────────────────────────

describe("Property 13 — Email Uniqueness Is Database-Enforced", () => {
  /**
   * This property is enforced at the database schema level (unique index on email).
   * The unit test demonstrates that AuthService.register() correctly catches and
   * surfaces a duplicate-key-like condition when a user with the same email exists,
   * which is what the DB unique index produces in production.
   *
   * Validates: Requirements 9.4
   */

  let service: AuthService;
  let userModelMock: Record<string, jest.Mock>;

  beforeEach(async () => {
    userModelMock = {
      findOne: jest.fn(),
      create: jest.fn(),
      findById: jest.fn(),
      findByIdAndUpdate: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        TotpService,
        { provide: getModelToken(User.name), useValue: userModelMock },
        {
          provide: JwtService,
          useValue: new (jest.requireMock("@nestjs/jwt").JwtService)(),
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue("secret") },
        },
        { provide: AuditService, useValue: { enqueue: jest.fn() } },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  it("register succeeds when no existing user has the same email", async () => {
    userModelMock["findOne"]!.mockReturnValue({
      exec: jest.fn().mockResolvedValue(null),
    });
    const createdUser = buildUserRecord();
    userModelMock["create"]!.mockResolvedValue(createdUser);
    userModelMock["findById"]!.mockReturnValue({
      exec: jest.fn().mockResolvedValue(createdUser),
    });

    const result = await service.register({
      email: "unique@example.com",
      firstName: "A",
      lastName: "B",
      password: "password123",
    });

    expect(result).toBeDefined();
    expect(userModelMock["create"]).toHaveBeenCalledWith(
      expect.objectContaining({ email: "unique@example.com" }),
    );
  });

  it("register throws ConflictException when an existing user has the same email", async () => {
    // Simulates what happens when the unique index is violated at application level:
    // findOne returns an existing document, service throws ConflictException
    userModelMock["findOne"]!.mockReturnValue({
      exec: jest
        .fn()
        .mockResolvedValue(buildUserRecord({ email: "dup@example.com" })),
    });

    await expect(
      service.register({
        email: "dup@example.com",
        firstName: "A",
        lastName: "B",
        password: "password123",
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("email is normalised to lowercase before uniqueness check", async () => {
    // User registered with uppercase letters should collide with the lowercase version
    userModelMock["findOne"]!.mockReturnValue({
      exec: jest
        .fn()
        .mockResolvedValue(buildUserRecord({ email: "mixed@example.com" })),
    });

    await expect(
      service.register({
        email: "MIXED@EXAMPLE.COM",
        firstName: "A",
        lastName: "B",
        password: "password123",
      }),
    ).rejects.toMatchObject({ status: 409 });

    // findOne is always called with the lowercased version
    expect(userModelMock["findOne"]).toHaveBeenCalledWith({
      email: "mixed@example.com",
    });
  });
});

describe("Property 14 — Refresh Token Replay Invalidates All Tokens", () => {
  /**
   * When a refresh token that has already been rotated (removed from refreshTokens[])
   * is presented again, AuthService MUST:
   *   1. Fail to find the token in the user's refreshTokens array
   *   2. Wipe ALL remaining refresh tokens for that user
   *   3. Throw UnauthorizedException (HTTP 401)
   *
   * Validates: Requirements 10.5
   */

  let service: AuthService;
  let userModelMock: Record<string, jest.Mock>;

  beforeEach(async () => {
    userModelMock = {
      findOne: jest.fn(),
      create: jest.fn(),
      findById: jest.fn(),
      findByIdAndUpdate: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        TotpService,
        { provide: getModelToken(User.name), useValue: userModelMock },
        {
          provide: JwtService,
          useValue: new (jest.requireMock("@nestjs/jwt").JwtService)(),
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue("secret") },
        },
        { provide: AuditService, useValue: { enqueue: jest.fn() } },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  it("presenting an already-rotated token wipes all refresh tokens and returns 401", async () => {
    // Simulate a token that is NOT in the user's refreshTokens (already rotated)
    // The JwtService mock encodes sub into the token, so decode returns { sub: 'user-id-1' }
    const jwtSvc = new (jest.requireMock("@nestjs/jwt").JwtService)();
    const rotatedToken = await jwtSvc.signAsync({
      sub: "user-id-1",
      type: "refresh",
    });

    // User has a DIFFERENT active refresh token (the new one issued after rotation)
    const differentTokenHash = "bcrypt:some-other-signed-token";
    const user = buildUserRecord({
      refreshTokens: [
        {
          tokenHash: differentTokenHash,
          expiresAt: new Date(Date.now() + 999999999),
        },
      ],
    });

    userModelMock["findById"]!.mockReturnValue({
      select: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(user) }),
    });

    await expect(service.refreshTokens(rotatedToken)).rejects.toThrow(
      UnauthorizedException,
    );

    // All remaining tokens must be wiped
    expect(user.refreshTokens).toHaveLength(0);
    expect(user.save).toHaveBeenCalled();
  });

  it("presenting the same valid token twice invalidates all tokens on the second call", async () => {
    const jwtSvc = new (jest.requireMock("@nestjs/jwt").JwtService)();
    const validToken = await jwtSvc.signAsync({
      sub: "user-id-2",
      type: "refresh",
    });

    // The hash stored in the DB matches this token (bcrypt mock: `bcrypt:${token}`)
    const matchingHash = `bcrypt:${validToken}`;
    const anotherHash = `bcrypt:another-valid-token`;

    const userAfterFirstRefresh = buildUserRecord({
      _id: "user-id-2",
      // After the first successful refresh, the original token is gone.
      // The user now has a NEW token only.
      refreshTokens: [
        { tokenHash: anotherHash, expiresAt: new Date(Date.now() + 999999999) },
      ],
    });

    // On the SECOND call with the original token, the hash no longer matches → replay
    userModelMock["findById"]!.mockReturnValue({
      select: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(userAfterFirstRefresh),
      }),
    });

    // matchingHash is NOT in refreshTokens (simulating post-rotation state)
    void matchingHash; // the original token's hash has been removed after first use

    await expect(service.refreshTokens(validToken)).rejects.toThrow(
      UnauthorizedException,
    );

    // All tokens must be wiped as replay protection
    expect(userAfterFirstRefresh.refreshTokens).toHaveLength(0);
    expect(userAfterFirstRefresh.save).toHaveBeenCalled();
  });

  it("a valid non-replayed token successfully rotates and returns new tokens", async () => {
    const jwtSvc = new (jest.requireMock("@nestjs/jwt").JwtService)();
    const validToken = await jwtSvc.signAsync({
      sub: "user-id-3",
      type: "refresh",
    });
    const matchingHash = `bcrypt:${validToken}`;

    const user = buildUserRecord({
      _id: "user-id-3",
      refreshTokens: [
        {
          tokenHash: matchingHash,
          expiresAt: new Date(Date.now() + 999999999),
        },
      ],
    });

    userModelMock["findById"]!.mockReturnValue({
      select: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(user) }),
    });

    const result = await service.refreshTokens(validToken);

    expect(result).toHaveProperty("accessToken");
    expect(result).toHaveProperty("refreshToken");
    expect(result.accessToken).toBeTruthy();
    expect(result.refreshToken).toBeTruthy();

    // The old token should be removed and a new one added
    // After rotation: splice removes old, issueTokens pushes new
    expect(user.save).toHaveBeenCalled();
  });

  it("an expired token does not trigger replay — returns 401 without wiping tokens", async () => {
    const jwtSvc = new (jest.requireMock("@nestjs/jwt").JwtService)();
    const expiredToken = await jwtSvc.signAsync({
      sub: "user-id-4",
      type: "refresh",
    });
    const matchingHash = `bcrypt:${expiredToken}`;

    const anotherValidHash = `bcrypt:another-valid-token`;

    const user = buildUserRecord({
      _id: "user-id-4",
      refreshTokens: [
        // The expired token exists in the DB
        { tokenHash: matchingHash, expiresAt: new Date(Date.now() - 10000) }, // already expired
        // A second, still-valid token
        {
          tokenHash: anotherValidHash,
          expiresAt: new Date(Date.now() + 999999999),
        },
      ],
    });

    userModelMock["findById"]!.mockReturnValue({
      select: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(user) }),
    });

    await expect(service.refreshTokens(expiredToken)).rejects.toThrow(
      UnauthorizedException,
    );

    // Only the expired token is removed; the other valid token must remain
    expect(user.refreshTokens).toHaveLength(1);
    expect(user.refreshTokens[0]!.tokenHash).toBe(anotherValidHash);
    expect(user.save).toHaveBeenCalled();
  });
});

describe("Property 15 — TOTP Is Required Before Token Issuance for Privileged Roles", () => {
  /**
   * For any privileged user (super_admin or country_manager):
   *   - totpEnabled = false → HTTP 403 TOTP_SETUP_REQUIRED
   *   - totpEnabled = true, no totpCode → HTTP 401
   *   - totpEnabled = true, invalid totpCode → HTTP 401
   *   - totpEnabled = true, valid totpCode → resolves with { accessToken, refreshToken }
   * For non-privileged users (customer, store_manager) → login succeeds without TOTP.
   *
   * Validates: Requirements 11.1, 11.5
   */

  let service: AuthService;
  let userModelMock: Record<string, jest.Mock>;

  // Pull the verifySync mock reference so individual tests can override it
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const otplibMock = jest.requireMock("otplib") as { verifySync: jest.Mock };

  beforeEach(async () => {
    userModelMock = {
      findOne: jest.fn(),
      create: jest.fn(),
      findById: jest.fn(),
      findByIdAndUpdate: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        TotpService,
        { provide: getModelToken(User.name), useValue: userModelMock },
        {
          provide: JwtService,
          useValue: new (jest.requireMock("@nestjs/jwt").JwtService)(),
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue("secret") },
        },
        { provide: AuditService, useValue: { enqueue: jest.fn() } },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);

    // Reset to the default (invalid TOTP) before each test
    otplibMock.verifySync.mockReturnValue({ valid: false });
  });

  // ── Helper: build a user findOne chain ───────────────────────────────

  function mockFindOne(userOverrides: Record<string, unknown>) {
    const user = buildUserRecord(userOverrides);
    userModelMock["findOne"]!.mockReturnValue({
      select: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(user),
      }),
    });
    return user;
  }

  // ── super_admin: TOTP not yet set up → HTTP 403 TOTP_SETUP_REQUIRED ──

  it("super_admin with totpEnabled=false throws ForbiddenException (HTTP 403)", async () => {
    mockFindOne({
      roles: [{ role: "super_admin", scopeType: "company", scopeId: null }],
      totpEnabled: false,
      passwordHash: "bcrypt:password",
    });

    await expect(
      service.login({ email: "admin@example.com", password: "password" }),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: "TOTP_SETUP_REQUIRED" },
    });
  });

  // ── country_manager: TOTP not yet set up → HTTP 403 ──────────────────

  it("country_manager with totpEnabled=false throws ForbiddenException (HTTP 403)", async () => {
    mockFindOne({
      roles: [
        { role: "country_manager", scopeType: "country", scopeId: "country-1" },
      ],
      totpEnabled: false,
      passwordHash: "bcrypt:password",
    });

    await expect(
      service.login({ email: "mgr@example.com", password: "password" }),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: "TOTP_SETUP_REQUIRED" },
    });
  });

  // ── super_admin: TOTP enabled but no totpCode supplied → HTTP 401 ────

  it("super_admin with totpEnabled=true and no totpCode throws UnauthorizedException (HTTP 401)", async () => {
    mockFindOne({
      roles: [{ role: "super_admin", scopeType: "company", scopeId: null }],
      totpEnabled: true,
      totpSecret: "SECRET",
      passwordHash: "bcrypt:password",
    });

    await expect(
      service.login({ email: "admin@example.com", password: "password" }),
    ).rejects.toThrow(UnauthorizedException);
  });

  // ── super_admin: TOTP enabled, invalid totpCode → HTTP 401 ───────────

  it("super_admin with totpEnabled=true and an invalid totpCode throws UnauthorizedException", async () => {
    // verifySync already returns { valid: false } by default (set in beforeEach)
    mockFindOne({
      roles: [{ role: "super_admin", scopeType: "company", scopeId: null }],
      totpEnabled: true,
      totpSecret: "SECRET",
      passwordHash: "bcrypt:password",
    });

    await expect(
      service.login({
        email: "admin@example.com",
        password: "password",
        totpCode: "000000",
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  // ── super_admin: TOTP enabled, valid totpCode → tokens issued ────────

  it("super_admin with totpEnabled=true and a valid totpCode resolves with accessToken and refreshToken", async () => {
    // Override the TOTP mock to approve this one code
    otplibMock.verifySync.mockReturnValueOnce({ valid: true });

    const user = mockFindOne({
      roles: [{ role: "super_admin", scopeType: "company", scopeId: null }],
      totpEnabled: true,
      totpSecret: "SECRET",
      passwordHash: "bcrypt:password",
    });

    // issueTokens calls user.save() — the mock already provides it via buildUserRecord
    void user;

    const result = await service.login({
      email: "admin@example.com",
      password: "password",
      totpCode: "123456",
    });

    expect(result).toHaveProperty("accessToken");
    expect(result).toHaveProperty("refreshToken");
    expect(result.accessToken).toBeTruthy();
    expect(result.refreshToken).toBeTruthy();
  });

  // ── Non-privileged user: no TOTP required → login succeeds ───────────

  it("customer role with totpEnabled=false logs in successfully without any totpCode", async () => {
    mockFindOne({
      roles: [{ role: "customer", scopeType: "company", scopeId: null }],
      totpEnabled: false,
      passwordHash: "bcrypt:password",
    });

    const result = await service.login({
      email: "cust@example.com",
      password: "password",
    });

    expect(result).toHaveProperty("accessToken");
    expect(result).toHaveProperty("refreshToken");
  });

  it("store_manager role with totpEnabled=false logs in successfully without any totpCode", async () => {
    mockFindOne({
      roles: [
        { role: "store_manager", scopeType: "store", scopeId: "store-1" },
      ],
      totpEnabled: false,
      passwordHash: "bcrypt:password",
    });

    const result = await service.login({
      email: "storemgr@example.com",
      password: "password",
    });

    expect(result).toHaveProperty("accessToken");
    expect(result).toHaveProperty("refreshToken");
  });
});
