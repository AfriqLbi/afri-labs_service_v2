import { BadRequestException } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { ConfigService } from "@nestjs/config";
import * as crypto from "crypto";

import { ResendWebhookController } from "./resend-webhook.controller";
import { MessageLog } from "./schemas/message-log.schema";
import { Suppression } from "./schemas/suppression.schema";

// ── Helpers ──────────────────────────────────────────────────────────────────

const WEBHOOK_SECRET = "whsec_dGVzdHNlY3JldGtleWZvcnVuaXR0ZXN0czEyMzQ1Njc=";

/** Build the Svix HMAC-SHA256 signature for the given payload. */
function buildSignature(
  svixId: string,
  svixTimestamp: string,
  rawBody: string,
  secret: string = WEBHOOK_SECRET,
): string {
  const secretBytes = Buffer.from(
    secret.startsWith("whsec_") ? secret.slice(6) : secret,
    "base64",
  );
  const toSign = `${svixId}.${svixTimestamp}.${rawBody}`;
  const sig = crypto
    .createHmac("sha256", secretBytes)
    .update(toSign)
    .digest("base64");
  return `v1,${sig}`;
}

/** Minimal Express-like request object used in every test. */
function makeReq(body: object): { rawBody: Buffer; body: object } {
  const bodyStr = JSON.stringify(body);
  return {
    rawBody: Buffer.from(bodyStr, "utf8"),
    body,
  };
}

/** Build Svix headers for a payload. */
function makeSvixHeaders(
  bodyStr: string,
  secret: string = WEBHOOK_SECRET,
): { svixId: string; svixTimestamp: string; svixSignature: string } {
  const svixId = "msg_test_id_001";
  const svixTimestamp = String(Math.floor(Date.now() / 1000));
  const svixSignature = buildSignature(svixId, svixTimestamp, bodyStr, secret);
  return { svixId, svixTimestamp, svixSignature };
}

// ── Mock factories ────────────────────────────────────────────────────────────

function buildFindOneAndUpdateMock() {
  return jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) });
}

function buildUpdateOneMock() {
  return jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) });
}

function buildMocks() {
  const messageLogModel = {
    findOneAndUpdate: buildFindOneAndUpdateMock(),
  };
  const suppressionModel = {
    updateOne: buildUpdateOneMock(),
  };
  const configService = {
    get: jest.fn().mockImplementation((key: string) => {
      if (key === "resend") return { webhookSecret: WEBHOOK_SECRET };
      return undefined;
    }),
  };
  return { messageLogModel, suppressionModel, configService };
}

async function buildController(mocks: ReturnType<typeof buildMocks>) {
  const module: TestingModule = await Test.createTestingModule({
    controllers: [ResendWebhookController],
    providers: [
      { provide: ConfigService, useValue: mocks.configService },
      {
        provide: getModelToken(MessageLog.name),
        useValue: mocks.messageLogModel,
      },
      {
        provide: getModelToken(Suppression.name),
        useValue: mocks.suppressionModel,
      },
    ],
  }).compile();

  return module.get(ResendWebhookController);
}

// ── Test suite ────────────────────────────────────────────────────────────────

/**
 * ResendWebhookController — Task 27.1
 *
 * Validates: Requirements 36.3, 36.5, 36.6, 36.7
 */
describe("ResendWebhookController (Task 27.1)", () => {
  // ── Signature verification ─────────────────────────────────────────────────

  describe("signature verification", () => {
    it("returns HTTP 400 when svix headers are missing", async () => {
      const mocks = buildMocks();
      const controller = await buildController(mocks);

      const payload = { type: "email.delivered", data: { email_id: "msg_1" } };
      const req = makeReq(payload);

      await expect(
        controller.handleResendWebhook(req as any, "", "", ""),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.messageLogModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it("returns HTTP 400 when svix signature is invalid", async () => {
      const mocks = buildMocks();
      const controller = await buildController(mocks);

      const payload = { type: "email.delivered", data: { email_id: "msg_1" } };
      const bodyStr = JSON.stringify(payload);
      const req = makeReq(payload);
      const { svixId, svixTimestamp } = makeSvixHeaders(bodyStr);

      await expect(
        controller.handleResendWebhook(
          req as any,
          svixId,
          svixTimestamp,
          "v1,invalidsignaturevalue",
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.messageLogModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it("returns HTTP 400 when secret is wrong", async () => {
      const mocks = buildMocks();
      const controller = await buildController(mocks);

      const payload = { type: "email.delivered", data: { email_id: "msg_1" } };
      const bodyStr = JSON.stringify(payload);
      const req = makeReq(payload);

      // Sign with a different secret
      const wrongSecret = "whsec_d3JvbmdzZWNyZXRrZXlmb3J1bml0dGVzdHMx";
      const { svixId, svixTimestamp, svixSignature } = makeSvixHeaders(
        bodyStr,
        wrongSecret,
      );

      await expect(
        controller.handleResendWebhook(
          req as any,
          svixId,
          svixTimestamp,
          svixSignature,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.messageLogModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it("accepts a valid svix signature", async () => {
      const mocks = buildMocks();
      const controller = await buildController(mocks);

      const payload = { type: "email.delivered", data: { email_id: "msg_1" } };
      const bodyStr = JSON.stringify(payload);
      const req = makeReq(payload);
      const { svixId, svixTimestamp, svixSignature } = makeSvixHeaders(bodyStr);

      const result = await controller.handleResendWebhook(
        req as any,
        svixId,
        svixTimestamp,
        svixSignature,
      );

      expect(result).toEqual({ received: true });
    });
  });

  // ── email.delivered ────────────────────────────────────────────────────────

  describe("email.delivered event", () => {
    it("updates MessageLog status to 'delivered' and sets deliveredAt", async () => {
      const mocks = buildMocks();
      const controller = await buildController(mocks);

      const payload = {
        type: "email.delivered",
        data: { email_id: "msg_delivered_1", to: ["user@example.com"] },
      };
      const bodyStr = JSON.stringify(payload);
      const req = makeReq(payload);
      const { svixId, svixTimestamp, svixSignature } = makeSvixHeaders(bodyStr);

      await controller.handleResendWebhook(
        req as any,
        svixId,
        svixTimestamp,
        svixSignature,
      );

      expect(mocks.messageLogModel.findOneAndUpdate).toHaveBeenCalledWith(
        { resendMessageId: "msg_delivered_1" },
        expect.objectContaining({
          $set: expect.objectContaining({ status: "delivered" }),
        }),
      );

      const setArg = (mocks.messageLogModel.findOneAndUpdate as jest.Mock).mock
        .calls[0][1] as { $set: Record<string, unknown> };
      expect(setArg.$set["deliveredAt"]).toBeInstanceOf(Date);

      // No suppression record for delivered emails
      expect(mocks.suppressionModel.updateOne).not.toHaveBeenCalled();
    });
  });

  // ── email.bounced ──────────────────────────────────────────────────────────

  describe("email.bounced event", () => {
    it("updates MessageLog status to 'bounced' and upserts Suppression with reason 'bounce'", async () => {
      const mocks = buildMocks();
      const controller = await buildController(mocks);

      const payload = {
        type: "email.bounced",
        data: { email_id: "msg_bounced_1", to: ["bounce@example.com"] },
      };
      const bodyStr = JSON.stringify(payload);
      const req = makeReq(payload);
      const { svixId, svixTimestamp, svixSignature } = makeSvixHeaders(bodyStr);

      await controller.handleResendWebhook(
        req as any,
        svixId,
        svixTimestamp,
        svixSignature,
      );

      expect(mocks.messageLogModel.findOneAndUpdate).toHaveBeenCalledWith(
        { resendMessageId: "msg_bounced_1" },
        { $set: { status: "bounced" } },
      );

      expect(mocks.suppressionModel.updateOne).toHaveBeenCalledWith(
        { email: "bounce@example.com" },
        expect.objectContaining({
          $set: expect.objectContaining({ reason: "bounce" }),
        }),
        { upsert: true },
      );
    });

    it("sets suppressedAt as a Date on the Suppression upsert", async () => {
      const mocks = buildMocks();
      const controller = await buildController(mocks);

      const payload = {
        type: "email.bounced",
        data: { email_id: "msg_b2", to: ["b2@example.com"] },
      };
      const bodyStr = JSON.stringify(payload);
      const req = makeReq(payload);
      const { svixId, svixTimestamp, svixSignature } = makeSvixHeaders(bodyStr);

      await controller.handleResendWebhook(
        req as any,
        svixId,
        svixTimestamp,
        svixSignature,
      );

      const setArg = (mocks.suppressionModel.updateOne as jest.Mock).mock
        .calls[0][1] as { $set: Record<string, unknown> };
      expect(setArg.$set["suppressedAt"]).toBeInstanceOf(Date);
    });
  });

  // ── email.complained ───────────────────────────────────────────────────────

  describe("email.complained event", () => {
    it("updates MessageLog status to 'complained' and upserts Suppression with reason 'complaint'", async () => {
      const mocks = buildMocks();
      const controller = await buildController(mocks);

      const payload = {
        type: "email.complained",
        data: { email_id: "msg_complaint_1", to: ["spam@example.com"] },
      };
      const bodyStr = JSON.stringify(payload);
      const req = makeReq(payload);
      const { svixId, svixTimestamp, svixSignature } = makeSvixHeaders(bodyStr);

      await controller.handleResendWebhook(
        req as any,
        svixId,
        svixTimestamp,
        svixSignature,
      );

      expect(mocks.messageLogModel.findOneAndUpdate).toHaveBeenCalledWith(
        { resendMessageId: "msg_complaint_1" },
        { $set: { status: "complained" } },
      );

      expect(mocks.suppressionModel.updateOne).toHaveBeenCalledWith(
        { email: "spam@example.com" },
        expect.objectContaining({
          $set: expect.objectContaining({ reason: "complaint" }),
        }),
        { upsert: true },
      );
    });
  });

  // ── Idempotent DB writes ───────────────────────────────────────────────────

  describe("idempotent update semantics", () => {
    it("uses $set (never replaces the document) for MessageLog update on delivered", async () => {
      const mocks = buildMocks();
      const controller = await buildController(mocks);

      const payload = {
        type: "email.delivered",
        data: { email_id: "msg_idem", to: ["idem@example.com"] },
      };
      const bodyStr = JSON.stringify(payload);
      const req = makeReq(payload);
      const { svixId, svixTimestamp, svixSignature } = makeSvixHeaders(bodyStr);

      await controller.handleResendWebhook(
        req as any,
        svixId,
        svixTimestamp,
        svixSignature,
      );

      const updateArg = (mocks.messageLogModel.findOneAndUpdate as jest.Mock)
        .mock.calls[0][1] as Record<string, unknown>;
      // Must use $set, not a plain replacement
      expect(Object.keys(updateArg)).toEqual(["$set"]);
    });

    it("uses upsert:true on suppression to handle duplicate bounce gracefully", async () => {
      const mocks = buildMocks();
      const controller = await buildController(mocks);

      const payload = {
        type: "email.bounced",
        data: { email_id: "msg_dup", to: ["dup@example.com"] },
      };
      const bodyStr = JSON.stringify(payload);
      const req = makeReq(payload);
      const { svixId, svixTimestamp, svixSignature } = makeSvixHeaders(bodyStr);

      await controller.handleResendWebhook(
        req as any,
        svixId,
        svixTimestamp,
        svixSignature,
      );

      const opts = (mocks.suppressionModel.updateOne as jest.Mock).mock
        .calls[0][2] as Record<string, unknown>;
      expect(opts["upsert"]).toBe(true);
    });
  });

  // ── Unknown event types ────────────────────────────────────────────────────

  describe("unknown event types", () => {
    it("returns { received: true } and makes no DB writes for unknown events", async () => {
      const mocks = buildMocks();
      const controller = await buildController(mocks);

      const payload = {
        type: "email.opened",
        data: { email_id: "msg_opened", to: ["open@example.com"] },
      };
      const bodyStr = JSON.stringify(payload);
      const req = makeReq(payload);
      const { svixId, svixTimestamp, svixSignature } = makeSvixHeaders(bodyStr);

      const result = await controller.handleResendWebhook(
        req as any,
        svixId,
        svixTimestamp,
        svixSignature,
      );

      expect(result).toEqual({ received: true });
      expect(mocks.messageLogModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.suppressionModel.updateOne).not.toHaveBeenCalled();
    });
  });

  // ── Edge cases ─────────────────────────────────────────────────────────────

  describe("edge cases", () => {
    it("handles missing email_id gracefully (no MessageLog update) for bounced", async () => {
      const mocks = buildMocks();
      const controller = await buildController(mocks);

      const payload = {
        type: "email.bounced",
        data: { to: ["noident@example.com"] }, // no email_id
      };
      const bodyStr = JSON.stringify(payload);
      const req = makeReq(payload);
      const { svixId, svixTimestamp, svixSignature } = makeSvixHeaders(bodyStr);

      await expect(
        controller.handleResendWebhook(
          req as any,
          svixId,
          svixTimestamp,
          svixSignature,
        ),
      ).resolves.toEqual({ received: true });

      expect(mocks.messageLogModel.findOneAndUpdate).not.toHaveBeenCalled();
      // Suppression should still be created
      expect(mocks.suppressionModel.updateOne).toHaveBeenCalledWith(
        { email: "noident@example.com" },
        expect.anything(),
        { upsert: true },
      );
    });

    it("lowercases the recipient email before suppression upsert", async () => {
      const mocks = buildMocks();
      const controller = await buildController(mocks);

      const payload = {
        type: "email.bounced",
        data: { email_id: "msg_case", to: ["User@Example.COM"] },
      };
      const bodyStr = JSON.stringify(payload);
      const req = makeReq(payload);
      const { svixId, svixTimestamp, svixSignature } = makeSvixHeaders(bodyStr);

      await controller.handleResendWebhook(
        req as any,
        svixId,
        svixTimestamp,
        svixSignature,
      );

      const filter = (mocks.suppressionModel.updateOne as jest.Mock).mock
        .calls[0][0] as { email: string };
      expect(filter.email).toBe("user@example.com");
    });
  });
});
