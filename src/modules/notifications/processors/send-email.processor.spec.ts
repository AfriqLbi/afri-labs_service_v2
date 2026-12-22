import { NotFoundException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { ConfigService } from "@nestjs/config";
import { Job } from "bullmq";

import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import { SendEmailProcessor } from "./send-email.processor";
import { NotificationTemplate } from "../schemas/notification-template.schema";
import { MessageLog } from "../schemas/message-log.schema";
import { Suppression } from "../schemas/suppression.schema";
import { ConsentRecord } from "../schemas/consent-record.schema";
import { SEND_EMAIL_JOB_NAME, SendEmailJobData } from "../notifications.service";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeJob(data: SendEmailJobData, id = "job-1"): Job {
  return {
    id,
    name: SEND_EMAIL_JOB_NAME,
    data,
  } as unknown as Job;
}

function makeTemplate(overrides: Partial<{
  type: string;
  locale: string;
  subject: string;
  htmlBody: string;
  textBody: string;
}> = {}) {
  return {
    type: overrides.type ?? "order_placed",
    locale: overrides.locale ?? "en",
    subject: overrides.subject ?? "Order {{orderNumber}} placed",
    htmlBody: overrides.htmlBody ?? "<p>Hello {{customerName}}, your order {{orderNumber}} is confirmed.</p>",
    textBody: overrides.textBody ?? "Hello {{customerName}}, your order {{orderNumber}} is confirmed.",
  };
}

const BASE_JOB_DATA: SendEmailJobData = {
  templateType: "order_placed",
  recipientEmail: "buyer@example.com",
  data: { customerName: "Alice", orderNumber: "LAB-20240101-0001" },
  idempotencyKey: "order_placed:order-abc",
  storeId: "507f1f77bcf86cd799439011",
  countryId: "507f1f77bcf86cd799439012",
};

// ─── Mock factories ───────────────────────────────────────────────────────────

function buildMocks() {
  const templateModel = {
    findOne: jest.fn(),
  };
  const messageLogModel = {
    findOne: jest.fn(),
    create: jest.fn(),
  };
  const suppressionModel = {
    findOne: jest.fn(),
  };
  const consentRecordModel = {
    findOne: jest.fn(),
  };
  const configService = {
    get: jest.fn((key: string, fallback?: string) => {
      const values: Record<string, string> = {
        RESEND_API_KEY: "re_test_key",
        RESEND_TRANSACTIONAL_FROM: "noreply@labi.test",
        RESEND_MARKETING_FROM: "hello@labi.test",
      };
      return values[key] ?? fallback;
    }),
  };

  return { templateModel, messageLogModel, suppressionModel, consentRecordModel, configService };
}

async function buildProcessor(mocks: ReturnType<typeof buildMocks>): Promise<SendEmailProcessor> {
  const moduleRef = await Test.createTestingModule({
    providers: [
      SendEmailProcessor,
      { provide: getModelToken(NotificationTemplate.name), useValue: mocks.templateModel },
      { provide: getModelToken(MessageLog.name), useValue: mocks.messageLogModel },
      { provide: getModelToken(Suppression.name), useValue: mocks.suppressionModel },
      { provide: getModelToken(ConsentRecord.name), useValue: mocks.consentRecordModel },
      { provide: ConfigService, useValue: mocks.configService },
    ],
  }).compile();

  return moduleRef.get(SendEmailProcessor);
}

/** Wire up a `.findOne()` mock to return the given value via `.lean().exec()`. */
function mockFindOne(model: { findOne: jest.Mock }, result: unknown) {
  model.findOne.mockReturnValue({
    lean: () => ({ exec: () => Promise.resolve(result) }),
  });
}

/** Wire up a `.findOne()` mock chained without `.lean()` for templateModel (returns .exec()). */
function mockTemplateFindOne(model: { findOne: jest.Mock }, result: unknown) {
  model.findOne.mockReturnValue({
    exec: () => Promise.resolve(result),
  });
}

// ─── Tests ────────────────────────────────────────────────────────────────────

/**
 * Task 26.4 — unit tests for SendEmailProcessor.process().
 *
 * Covers Requirements 35.1, 35.2, 35.3, 35.4, 36.2.
 */
describe("SendEmailProcessor.process (Task 26.4)", () => {

  describe("1. Idempotency — skips if MessageLog already has the idempotencyKey (Requirement 35.2)", () => {
    it("returns early without sending when MessageLog entry already exists", async () => {
      const mocks = buildMocks();
      mockFindOne(mocks.messageLogModel, { _id: "log-1", status: "sent" }); // existing log
      const processor = await buildProcessor(mocks);

      const job = makeJob(BASE_JOB_DATA);
      await processor.process(job);

      // suppression and template queries must NOT be reached
      expect(mocks.suppressionModel.findOne).not.toHaveBeenCalled();
      expect(mocks.templateModel.findOne).not.toHaveBeenCalled();
      expect(mocks.messageLogModel.create).not.toHaveBeenCalled();
    });
  });

  describe("2. Suppression — skips send and writes failed MessageLog (Requirement 36.2)", () => {
    it("writes a MessageLog with status='failed' and returns without hitting Resend", async () => {
      const mocks = buildMocks();
      // No existing log
      mockFindOne(mocks.messageLogModel, null);
      // Suppressed address
      mockFindOne(mocks.suppressionModel, { email: "buyer@example.com", reason: "bounce" });
      mocks.messageLogModel.create.mockResolvedValue({});

      const processor = await buildProcessor(mocks);
      const job = makeJob(BASE_JOB_DATA);
      await processor.process(job);

      expect(mocks.messageLogModel.create).toHaveBeenCalledTimes(1);
      const logPayload = mocks.messageLogModel.create.mock.calls[0][0];
      expect(logPayload.status).toBe("failed");
      expect(logPayload.idempotencyKey).toBe(BASE_JOB_DATA.idempotencyKey);
      expect(logPayload.recipientEmail).toBe("buyer@example.com");

      // Template was never fetched
      expect(mocks.templateModel.findOne).not.toHaveBeenCalled();
    });
  });

  describe("3. Missing template — throws NotFoundException (Requirement 35.4)", () => {
    it("throws NotFoundException when no template exists for the type/locale", async () => {
      const mocks = buildMocks();
      mockFindOne(mocks.messageLogModel, null);        // no existing log
      mockFindOne(mocks.suppressionModel, null);        // not suppressed
      mockTemplateFindOne(mocks.templateModel, null);  // template not found

      const processor = await buildProcessor(mocks);
      const job = makeJob(BASE_JOB_DATA);

      await expect(processor.process(job)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("4. Template rendering — compiles Handlebars with job data (Requirement 34.3)", () => {
    it("renders subject, htmlBody, textBody with the job data payload", async () => {
      const mocks = buildMocks();
      mockFindOne(mocks.messageLogModel, null);
      mockFindOne(mocks.suppressionModel, null);
      mockTemplateFindOne(mocks.templateModel, makeTemplate({
        subject: "Order {{orderNumber}} placed",
        htmlBody: "<p>Hello {{customerName}}</p>",
        textBody: "Hello {{customerName}}",
      }));
      mocks.messageLogModel.create.mockResolvedValue({});

      // Mock Resend to capture the rendered content
      let capturedEmail: Record<string, unknown> | null = null;
      jest.mock("resend", () => ({
        Resend: class {
          emails = {
            send: (payload: Record<string, unknown>) => {
              capturedEmail = payload;
              return Promise.resolve({ data: { id: "resend-msg-1" } });
            },
          };
        },
      }));

      const processor = await buildProcessor(mocks);

      // Patch the internal resend instance directly
      const resendSendSpy = jest
        .spyOn((processor as unknown as { resend: { emails: { send: jest.Mock } } }).resend.emails, "send")
        .mockResolvedValue({ data: { id: "resend-msg-1" }, error: null });

      const job = makeJob({
        ...BASE_JOB_DATA,
        data: { customerName: "Alice", orderNumber: "LAB-20240101-0001" },
      });
      await processor.process(job);

      expect(resendSendSpy).toHaveBeenCalledTimes(1);
      const callArgs = resendSendSpy.mock.calls[0][0] as Record<string, string>;
      expect(callArgs.subject).toBe("Order LAB-20240101-0001 placed");
      expect(callArgs.html).toContain("Hello Alice");
      expect(callArgs.text).toContain("Hello Alice");
    });
  });

  describe("5. Resend send — calls API with correct from/to/subject/html/text (Requirement 35.4)", () => {
    it("calls Resend with transactional sender for non-marketing templates", async () => {
      const mocks = buildMocks();
      mockFindOne(mocks.messageLogModel, null);
      mockFindOne(mocks.suppressionModel, null);
      mockTemplateFindOne(mocks.templateModel, makeTemplate());
      mocks.messageLogModel.create.mockResolvedValue({});

      const processor = await buildProcessor(mocks);
      const resendSpy = jest
        .spyOn((processor as unknown as { resend: { emails: { send: jest.Mock } } }).resend.emails, "send")
        .mockResolvedValue({ data: { id: "msg-id-tx" }, error: null });

      const job = makeJob(BASE_JOB_DATA);
      await processor.process(job);

      expect(resendSpy).toHaveBeenCalledTimes(1);
      const args = resendSpy.mock.calls[0][0] as Record<string, string>;
      expect(args.from).toBe("noreply@labi.test");
      expect(args.to).toBe("buyer@example.com");
    });
  });

  describe("6. MessageLog on success — writes 'sent' log with resendMessageId (Requirement 35.3)", () => {
    it("creates a MessageLog with status='sent', resendMessageId, and sentAt", async () => {
      const mocks = buildMocks();
      mockFindOne(mocks.messageLogModel, null);
      mockFindOne(mocks.suppressionModel, null);
      mockTemplateFindOne(mocks.templateModel, makeTemplate());
      mocks.messageLogModel.create.mockResolvedValue({});

      const processor = await buildProcessor(mocks);
      jest
        .spyOn((processor as unknown as { resend: { emails: { send: jest.Mock } } }).resend.emails, "send")
        .mockResolvedValue({ data: { id: "resend-abc" }, error: null });

      const job = makeJob(BASE_JOB_DATA);
      await processor.process(job);

      expect(mocks.messageLogModel.create).toHaveBeenCalledTimes(1);
      const logPayload = mocks.messageLogModel.create.mock.calls[0][0];
      expect(logPayload.status).toBe("sent");
      expect(logPayload.resendMessageId).toBe("resend-abc");
      expect(logPayload.idempotencyKey).toBe(BASE_JOB_DATA.idempotencyKey);
      expect(logPayload.recipientEmail).toBe("buyer@example.com");
      expect(logPayload.sentAt).toBeInstanceOf(Date);
    });
  });

  describe("7. MessageLog on failure — writes 'failed' log and rethrows (Requirement 35.3)", () => {
    it("writes a 'failed' MessageLog and rethrows so BullMQ retries", async () => {
      const mocks = buildMocks();
      mockFindOne(mocks.messageLogModel, null);
      mockFindOne(mocks.suppressionModel, null);
      mockTemplateFindOne(mocks.templateModel, makeTemplate());
      mocks.messageLogModel.create.mockResolvedValue({});

      const processor = await buildProcessor(mocks);
      const resendError = new Error("Resend API unavailable");
      jest
        .spyOn((processor as unknown as { resend: { emails: { send: jest.Mock } } }).resend.emails, "send")
        .mockRejectedValue(resendError);

      const job = makeJob(BASE_JOB_DATA);
      await expect(processor.process(job)).rejects.toThrow("Resend API unavailable");

      expect(mocks.messageLogModel.create).toHaveBeenCalledTimes(1);
      const logPayload = mocks.messageLogModel.create.mock.calls[0][0];
      expect(logPayload.status).toBe("failed");
      expect(logPayload.resendMessageId).toBeNull();
    });
  });

  describe("8. Non-send-email jobs — processor ignores unrecognised job names", () => {
    it("returns early without any DB queries for jobs with other names", async () => {
      const mocks = buildMocks();
      const processor = await buildProcessor(mocks);

      const foreignJob = { id: "job-x", name: "some-other-job", data: {} } as unknown as Job;
      await processor.process(foreignJob);

      expect(mocks.messageLogModel.findOne).not.toHaveBeenCalled();
      expect(mocks.suppressionModel.findOne).not.toHaveBeenCalled();
      expect(mocks.templateModel.findOne).not.toHaveBeenCalled();
    });
  });

  describe("9. MessageLog duplicate key — swallowed gracefully on suppression path", () => {
    it("does not propagate a duplicate-key error when writing a suppression log", async () => {
      const mocks = buildMocks();
      mockFindOne(mocks.messageLogModel, null);
      mockFindOne(mocks.suppressionModel, { email: "buyer@example.com", reason: "complaint" });
      mocks.messageLogModel.create.mockRejectedValue(
        Object.assign(new Error("E11000 duplicate key"), { code: 11000 }),
      );

      const processor = await buildProcessor(mocks);
      const job = makeJob(BASE_JOB_DATA);

      // Should NOT throw — duplicate key on MessageLog write is swallowed
      await expect(processor.process(job)).resolves.toBeUndefined();
    });
  });
});
