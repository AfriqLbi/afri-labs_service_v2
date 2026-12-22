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

import { CanActivate, NotFoundException } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { Types } from "mongoose";

import { ConsentController } from "./consent.controller";
import { ConsentRecord } from "./schemas/consent-record.schema";
import { User } from "../auth/schemas/user.schema";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { ScopeGuard } from "../../core/scope/scope.guard";
import { ScopeContext } from "../../shared/types/scope-context.types";

/** No-op guard stub — skips all authentication/scope checking in unit tests. */
const allowAllGuard: CanActivate = { canActivate: () => true };

// ── Mock factories ────────────────────────────────────────────────────────────

function buildUpdateOneMock(result: object = {}) {
  return jest
    .fn()
    .mockReturnValue({ exec: jest.fn().mockResolvedValue(result) });
}

function buildFindByIdMock(user: { email: string } | null) {
  const selectFn = jest.fn().mockReturnValue({
    exec: jest.fn().mockResolvedValue(user),
  });
  return jest.fn().mockReturnValue({ select: selectFn });
}

function buildMocks(userEmail: string | null = "user@example.com") {
  const consentRecordModel = {
    updateOne: buildUpdateOneMock(),
  };
  const userModel = {
    findById: buildFindByIdMock(userEmail ? { email: userEmail } : null),
  };
  return { consentRecordModel, userModel };
}

async function buildController(mocks: ReturnType<typeof buildMocks>) {
  const module: TestingModule = await Test.createTestingModule({
    controllers: [ConsentController],
    providers: [
      {
        provide: getModelToken(ConsentRecord.name),
        useValue: mocks.consentRecordModel,
      },
      {
        provide: getModelToken(User.name),
        useValue: mocks.userModel,
      },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(allowAllGuard)
    .overrideGuard(ScopeGuard)
    .useValue(allowAllGuard)
    .compile();

  return module.get(ConsentController);
}

/** Minimal ScopeContext stub for testing. */
function makeCtx(userId = "507f1f77bcf86cd799439011"): ScopeContext {
  return {
    userId,
    companyId: "507f1f77bcf86cd799439012",
    countryIds: [],
    storeIds: [],
    roles: ["customer"],
  };
}

// ── Test suite ────────────────────────────────────────────────────────────────

/**
 * ConsentController — Task 27.2
 *
 * Validates: Requirements 36.4, 36.5
 */
describe("ConsentController (Task 27.2)", () => {
  // ── POST /notifications/consent (opt in) ──────────────────────────────────

  describe("optIn — POST /notifications/consent", () => {
    it("returns { status: 'opted_in', email } with HTTP 200", async () => {
      const mocks = buildMocks("alice@example.com");
      const controller = await buildController(mocks);

      const result = await controller.optIn(makeCtx());

      expect(result).toEqual({
        status: "opted_in",
        email: "alice@example.com",
      });
    });

    it("upserts ConsentRecord with marketingConsent = true and revokedAt = null", async () => {
      const mocks = buildMocks("alice@example.com");
      const controller = await buildController(mocks);
      const userId = "507f1f77bcf86cd799439011";

      await controller.optIn(makeCtx(userId));

      expect(mocks.consentRecordModel.updateOne).toHaveBeenCalledWith(
        { userId: new Types.ObjectId(userId) },
        expect.objectContaining({
          $set: expect.objectContaining({
            marketingConsent: true,
            revokedAt: null,
          }),
        }),
        { upsert: true },
      );
    });

    it("sets source = 'preference_centre' on the upserted ConsentRecord", async () => {
      const mocks = buildMocks("alice@example.com");
      const controller = await buildController(mocks);

      await controller.optIn(makeCtx());

      const setArg = (mocks.consentRecordModel.updateOne as jest.Mock).mock
        .calls[0][1] as { $set: Record<string, unknown> };
      expect(setArg.$set["source"]).toBe("preference_centre");
    });

    it("sets consentedAt to a Date on the upserted ConsentRecord", async () => {
      const mocks = buildMocks("alice@example.com");
      const controller = await buildController(mocks);

      await controller.optIn(makeCtx());

      const setArg = (mocks.consentRecordModel.updateOne as jest.Mock).mock
        .calls[0][1] as { $set: Record<string, unknown> };
      expect(setArg.$set["consentedAt"]).toBeInstanceOf(Date);
    });

    it("throws NotFoundException when user does not exist", async () => {
      const mocks = buildMocks(null);
      const controller = await buildController(mocks);

      await expect(controller.optIn(makeCtx())).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it("does not call updateOne when user is not found", async () => {
      const mocks = buildMocks(null);
      const controller = await buildController(mocks);

      await expect(controller.optIn(makeCtx())).rejects.toThrow();
      expect(mocks.consentRecordModel.updateOne).not.toHaveBeenCalled();
    });

    it("resolves user by userId from ScopeContext", async () => {
      const mocks = buildMocks("bob@example.com");
      const controller = await buildController(mocks);
      const userId = "60b8d6b2f1e4a71234567890";

      await controller.optIn(makeCtx(userId));

      expect(mocks.userModel.findById).toHaveBeenCalledWith(userId);
    });
  });

  // ── DELETE /notifications/consent (opt out) ───────────────────────────────

  describe("optOut — DELETE /notifications/consent", () => {
    it("returns { status: 'opted_out', email } with HTTP 200", async () => {
      const mocks = buildMocks("bob@example.com");
      const controller = await buildController(mocks);

      const result = await controller.optOut(makeCtx());

      expect(result).toEqual({
        status: "opted_out",
        email: "bob@example.com",
      });
    });

    it("upserts ConsentRecord with marketingConsent = false and a Date revokedAt", async () => {
      const mocks = buildMocks("bob@example.com");
      const controller = await buildController(mocks);
      const userId = "507f1f77bcf86cd799439011";

      await controller.optOut(makeCtx(userId));

      expect(mocks.consentRecordModel.updateOne).toHaveBeenCalledWith(
        { userId: new Types.ObjectId(userId) },
        expect.objectContaining({
          $set: expect.objectContaining({
            marketingConsent: false,
          }),
        }),
        { upsert: true },
      );

      const setArg = (mocks.consentRecordModel.updateOne as jest.Mock).mock
        .calls[0][1] as { $set: Record<string, unknown> };
      expect(setArg.$set["revokedAt"]).toBeInstanceOf(Date);
    });

    it("sets revokedAt to a non-null Date (Requirement 36.5)", async () => {
      const mocks = buildMocks("bob@example.com");
      const controller = await buildController(mocks);

      await controller.optOut(makeCtx());

      const setArg = (mocks.consentRecordModel.updateOne as jest.Mock).mock
        .calls[0][1] as { $set: Record<string, unknown> };
      const revokedAt = setArg.$set["revokedAt"];
      expect(revokedAt).not.toBeNull();
      expect(revokedAt).toBeInstanceOf(Date);
    });

    it("uses upsert: true so opt-out works even when no prior ConsentRecord exists", async () => {
      const mocks = buildMocks("bob@example.com");
      const controller = await buildController(mocks);

      await controller.optOut(makeCtx());

      const opts = (mocks.consentRecordModel.updateOne as jest.Mock).mock
        .calls[0][2] as { upsert: boolean };
      expect(opts.upsert).toBe(true);
    });

    it("throws NotFoundException when user does not exist", async () => {
      const mocks = buildMocks(null);
      const controller = await buildController(mocks);

      await expect(controller.optOut(makeCtx())).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it("does not call updateOne when user is not found", async () => {
      const mocks = buildMocks(null);
      const controller = await buildController(mocks);

      await expect(controller.optOut(makeCtx())).rejects.toThrow();
      expect(mocks.consentRecordModel.updateOne).not.toHaveBeenCalled();
    });
  });

  // ── Shared behaviour ──────────────────────────────────────────────────────

  describe("shared behaviour", () => {
    it("optIn and optOut each make exactly one DB upsert", async () => {
      const mocks = buildMocks("user@example.com");
      const controller = await buildController(mocks);

      await controller.optIn(makeCtx());
      await controller.optOut(makeCtx());

      expect(mocks.consentRecordModel.updateOne).toHaveBeenCalledTimes(2);
    });

    it("uses ObjectId-typed userId as the upsert filter key", async () => {
      const mocks = buildMocks("user@example.com");
      const controller = await buildController(mocks);
      const userId = "507f1f77bcf86cd799439011";

      await controller.optIn(makeCtx(userId));

      const filterArg = (mocks.consentRecordModel.updateOne as jest.Mock).mock
        .calls[0][0] as { userId: Types.ObjectId };
      expect(filterArg.userId).toBeInstanceOf(Types.ObjectId);
      expect(filterArg.userId.toString()).toBe(userId);
    });

    it("returned email is the email from the User document", async () => {
      const email = "canonical@test.com";
      const mocks = buildMocks(email);
      const controller = await buildController(mocks);

      const result = await controller.optIn(makeCtx());

      expect(result.email).toBe(email);
    });
  });
});
