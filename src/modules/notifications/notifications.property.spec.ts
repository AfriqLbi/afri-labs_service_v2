import { Test } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { ConfigService } from "@nestjs/config";
import { Job } from "bullmq";

import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { SendEmailProcessor } from "./processors/send-email.processor";
import { NotificationTemplate } from "./schemas/notification-template.schema";
import { MessageLog } from "./schemas/message-log.schema";
import { Suppression } from "./schemas/suppression.schema";
import { ConsentRecord } from "./schemas/consent-record.schema";
import { SEND_EMAIL_JOB_NAME, SendEmailJobData } from "./notifications.service";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeJob(data: SendEmailJobData, id = "job-prop-1"): Job {
  return { id, name: SEND_EMAIL_JOB_NAME, data } as unknown as Job;
}

function makeTemplate(
  overrides: Partial<{
    type: string;
    locale: string;
    subject: string;
    htmlBody: string;
    textBody: string;
  }> = {},
) {
  return {
    type: overrides.type ?? "order_placed",
    locale: overrides.locale ?? "en",
    subject: overrides.subject ?? "Order {{orderNumber}} placed",
    htmlBody:
      overrides.htmlBody ??
      "<p>Hello {{customerName}}, your order {{orderNumber}} is confirmed.</p>",
    textBody:
      overrides.textBody ??
      "Hello {{customerName}}, your order {{orderNumber}} is confirmed.",
  };
}

function buildMocks() {
  const templateModel = { findOne: jest.fn() };
  const messageLogModel = { findOne: jest.fn(), create: jest.fn() };
  const suppressionModel = { findOne: jest.fn() };
  const consentRecordModel = { findOne: jest.fn() };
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
  return {
    templateModel,
    messageLogModel,
    suppressionModel,
    consentRecordModel,
    configService,
  };
}

async function buildProcessor(
  mocks: ReturnType<typeof buildMocks>,
): Promise<SendEmailProcessor> {
  const moduleRef = await Test.createTestingModule({
    providers: [
      SendEmailProcessor,
      {
        provide: getModelToken(NotificationTemplate.name),
        useValue: mocks.templateModel,
      },
      {
        provide: getModelToken(MessageLog.name),
        useValue: mocks.messageLogModel,
      },
      {
        provide: getModelToken(Suppression.name),
        useValue: mocks.suppressionModel,
      },
      {
        provide: getModelToken(ConsentRecord.name),
        useValue: mocks.consentRecordModel,
      },
      { provide: ConfigService, useValue: mocks.configService },
    ],
  }).compile();
  return moduleRef.get(SendEmailProcessor);
}

/** Wire up `.findOne()` → `.lean().exec()` returning `result`. */
function mockFindOne(model: { findOne: jest.Mock }, result: unknown) {
  model.findOne.mockReturnValue({
    lean: () => ({ exec: () => Promise.resolve(result) }),
  });
}

/** Wire up `.findOne()` → `.exec()` returning `result` (templateModel, no lean()). */
function mockTemplateFindOne(model: { findOne: jest.Mock }, result: unknown) {
  model.findOne.mockReturnValue({
    exec: () => Promise.resolve(result),
  });
}

/** Spy on the internal `resend.emails.send` with a default happy-path response. */
function spyResend(processor: SendEmailProcessor, resendId = "resend-prop-id") {
  return jest
    .spyOn(
      (processor as unknown as { resend: { emails: { send: jest.Mock } } })
        .resend.emails,
      "send",
    )
    .mockResolvedValue({ data: { id: resendId }, error: null });
}

const BASE_DATA: SendEmailJobData = {
  templateType: "order_placed",
  recipientEmail: "buyer@example.com",
  data: { customerName: "Alice", orderNumber: "LAB-20240101-0001" },
  idempotencyKey: "prop:order_placed:order-abc",
  storeId: "507f1f77bcf86cd799439011",
  countryId: "507f1f77bcf86cd799439012",
};

// ─── Property Tests ───────────────────────────────────────────────────────────

/**
 * Property-based tests for NotificationsModule correctness.
 *
 * Validates: Requirements 35.2, 35.3, 36.2
 */
describe("Notifications — correctness properties (Task 26.5)", () => {
  /**
   * Property 34 — MessageLog idempotencyKey is unique:
   * Calling process() twice with the same idempotencyKey causes messageLogModel.create
   * to be invoked exactly once; the second call is a no-op.
   *
   * Validates: Requirements 35.2
   */
  describe("Property 34 — Idempotency: duplicate key is a no-op", () => {
    it("calls messageLogModel.create exactly once when process() is invoked twice with the same idempotencyKey", async () => {
      const mocks = buildMocks();

      // First call: no existing log → proceeds to send
      mocks.messageLogModel.findOne
        .mockReturnValueOnce({
          lean: () => ({ exec: () => Promise.resolve(null) }), // 1st call: no log
        })
        // Second call: returns the log created by the first run
        .mockReturnValueOnce({
          lean: () => ({
            exec: () => Promise.resolve({ _id: "log-1", status: "sent" }),
          }),
        });

      mockFindOne(mocks.suppressionModel, null);
      mockTemplateFindOne(mocks.templateModel, makeTemplate());
      mocks.messageLogModel.create.mockResolvedValue({});

      const processor = await buildProcessor(mocks);
      spyResend(processor);

      const job = makeJob(BASE_DATA);

      // First invocation — goes through the full pipeline
      await processor.process(job);
      // Second invocation with identical idempotencyKey — must be a no-op
      await processor.process(job);

      // create() must have been called exactly once (by the first run)
      expect(mocks.messageLogModel.create).toHaveBeenCalledTimes(1);
    });

    it("does not call suppressionModel or templateModel on the duplicate run", async () => {
      const mocks = buildMocks();

      mocks.messageLogModel.findOne
        .mockReturnValueOnce({
          lean: () => ({ exec: () => Promise.resolve(null) }),
        })
        .mockReturnValueOnce({
          lean: () => ({
            exec: () => Promise.resolve({ _id: "log-2", status: "sent" }),
          }),
        });

      mockFindOne(mocks.suppressionModel, null);
      mockTemplateFindOne(mocks.templateModel, makeTemplate());
      mocks.messageLogModel.create.mockResolvedValue({});

      const processor = await buildProcessor(mocks);
      spyResend(processor);

      const job = makeJob({
        ...BASE_DATA,
        idempotencyKey: "prop:idem-no-op-test",
      });

      await processor.process(job);

      // Reset call counts after the first legitimate run
      mocks.suppressionModel.findOne.mockClear();
      mocks.templateModel.findOne.mockClear();

      await processor.process(job);

      // The second run must skip suppression and template queries entirely
      expect(mocks.suppressionModel.findOne).not.toHaveBeenCalled();
      expect(mocks.templateModel.findOne).not.toHaveBeenCalled();
    });
  });

  /**
   * Property 35 — Suppressed addresses never reach Resend:
   * When the recipient email is present in the suppressionModel, resend.emails.send
   * is never called, regardless of the template or job data.
   *
   * Validates: Requirements 36.2
   */
  describe("Property 35 — Suppressed addresses are never sent email", () => {
    it("never calls resend.emails.send when the recipient is suppressed (bounce reason)", async () => {
      const mocks = buildMocks();
      mockFindOne(mocks.messageLogModel, null);
      mockFindOne(mocks.suppressionModel, {
        email: "buyer@example.com",
        reason: "bounce",
      });
      mocks.messageLogModel.create.mockResolvedValue({});

      const processor = await buildProcessor(mocks);
      const resendSpy = spyResend(processor);

      await processor.process(makeJob(BASE_DATA));

      expect(resendSpy).not.toHaveBeenCalled();
    });

    it("never calls resend.emails.send when the recipient is suppressed (complaint reason)", async () => {
      const mocks = buildMocks();
      mockFindOne(mocks.messageLogModel, null);
      mockFindOne(mocks.suppressionModel, {
        email: "buyer@example.com",
        reason: "complaint",
      });
      mocks.messageLogModel.create.mockResolvedValue({});

      const processor = await buildProcessor(mocks);
      const resendSpy = spyResend(processor);

      await processor.process(
        makeJob({ ...BASE_DATA, recipientEmail: "buyer@example.com" }),
      );

      expect(resendSpy).not.toHaveBeenCalled();
    });

    it("never calls resend.emails.send when the recipient is suppressed (unsubscribe reason)", async () => {
      const mocks = buildMocks();
      mockFindOne(mocks.messageLogModel, null);
      mockFindOne(mocks.suppressionModel, {
        email: "unsubbed@example.com",
        reason: "unsubscribe",
      });
      mocks.messageLogModel.create.mockResolvedValue({});

      const processor = await buildProcessor(mocks);
      const resendSpy = spyResend(processor);

      await processor.process(
        makeJob({ ...BASE_DATA, recipientEmail: "unsubbed@example.com" }),
      );

      expect(resendSpy).not.toHaveBeenCalled();
    });

    it("writes a failed MessageLog when the recipient is suppressed", async () => {
      const mocks = buildMocks();
      mockFindOne(mocks.messageLogModel, null);
      mockFindOne(mocks.suppressionModel, {
        email: "buyer@example.com",
        reason: "bounce",
      });
      mocks.messageLogModel.create.mockResolvedValue({});

      const processor = await buildProcessor(mocks);
      spyResend(processor);

      await processor.process(makeJob(BASE_DATA));

      expect(mocks.messageLogModel.create).toHaveBeenCalledTimes(1);
      const logPayload = mocks.messageLogModel.create.mock
        .calls[0][0] as Record<string, unknown>;
      expect(logPayload.status).toBe("failed");
      expect(logPayload.recipientEmail).toBe("buyer@example.com");
    });
  });

  /**
   * Property 36 — Handlebars renders all context variables:
   * When process() receives a template containing {{customerName}} and {{orderNumber}},
   * the rendered subject, html, and text passed to resend.emails.send contain the
   * interpolated values from the job data context.
   *
   * Validates: Requirements 35.2 (via correct pipeline execution), 36.2 (downstream of suppression check)
   */
  describe("Property 36 — Handlebars renders all context variables", () => {
    it("interpolates {{customerName}} and {{orderNumber}} in subject, html, and text", async () => {
      const mocks = buildMocks();
      mockFindOne(mocks.messageLogModel, null);
      mockFindOne(mocks.suppressionModel, null);
      mockTemplateFindOne(
        mocks.templateModel,
        makeTemplate({
          subject: "Order {{orderNumber}} placed",
          htmlBody:
            "<p>Hello {{customerName}}, your order {{orderNumber}} is confirmed.</p>",
          textBody:
            "Hello {{customerName}}, your order {{orderNumber}} is confirmed.",
        }),
      );
      mocks.messageLogModel.create.mockResolvedValue({});

      const processor = await buildProcessor(mocks);
      const resendSpy = spyResend(processor);

      const job = makeJob({
        ...BASE_DATA,
        data: { customerName: "Alice", orderNumber: "LAB-20240101-0001" },
      });
      await processor.process(job);

      expect(resendSpy).toHaveBeenCalledTimes(1);
      const callArgs = resendSpy.mock.calls[0][0] as Record<string, string>;

      expect(callArgs.subject).toBe("Order LAB-20240101-0001 placed");
      expect(callArgs.html).toContain("Alice");
      expect(callArgs.html).toContain("LAB-20240101-0001");
      expect(callArgs.text).toContain("Alice");
      expect(callArgs.text).toContain("LAB-20240101-0001");
    });

    it("interpolates different context values correctly (Bob, different order number)", async () => {
      const mocks = buildMocks();
      mockFindOne(mocks.messageLogModel, null);
      mockFindOne(mocks.suppressionModel, null);
      // Use a distinct templateType so the in-process TEMPLATE_CACHE does not
      // return the subject compiled by an earlier test for "order_placed".
      mockTemplateFindOne(
        mocks.templateModel,
        makeTemplate({
          type: "order_shipped",
          subject: "Hi {{customerName}}, order {{orderNumber}} is ready",
          htmlBody:
            "<h1>Dear {{customerName}}</h1><p>Order: {{orderNumber}}</p>",
          textBody: "Dear {{customerName}}, Order: {{orderNumber}}",
        }),
      );
      mocks.messageLogModel.create.mockResolvedValue({});

      const processor = await buildProcessor(mocks);
      const resendSpy = spyResend(processor, "resend-bob-order");

      const job = makeJob({
        ...BASE_DATA,
        templateType: "order_shipped",
        recipientEmail: "bob@example.com",
        idempotencyKey: "prop:order_shipped:order-bob",
        data: { customerName: "Bob", orderNumber: "LAB-20240202-0042" },
      });
      await processor.process(job);

      expect(resendSpy).toHaveBeenCalledTimes(1);
      const callArgs = resendSpy.mock.calls[0][0] as Record<string, string>;

      expect(callArgs.subject).toBe("Hi Bob, order LAB-20240202-0042 is ready");
      expect(callArgs.html).toContain("Bob");
      expect(callArgs.html).toContain("LAB-20240202-0042");
      expect(callArgs.text).toContain("Bob");
      expect(callArgs.text).toContain("LAB-20240202-0042");
    });

    it("does not leave unrendered Handlebars tokens in the output", async () => {
      const mocks = buildMocks();
      mockFindOne(mocks.messageLogModel, null);
      mockFindOne(mocks.suppressionModel, null);
      mockTemplateFindOne(
        mocks.templateModel,
        makeTemplate({
          subject: "Order {{orderNumber}} placed",
          htmlBody: "<p>Hello {{customerName}}</p>",
          textBody: "Hello {{customerName}}",
        }),
      );
      mocks.messageLogModel.create.mockResolvedValue({});

      const processor = await buildProcessor(mocks);
      const resendSpy = spyResend(processor);

      const job = makeJob({
        ...BASE_DATA,
        data: { customerName: "Charlie", orderNumber: "LAB-20240303-0007" },
      });
      await processor.process(job);

      const callArgs = resendSpy.mock.calls[0][0] as Record<string, string>;

      // No unresolved {{...}} tokens should remain in the rendered output
      expect(callArgs.subject).not.toMatch(/\{\{/);
      expect(callArgs.html).not.toMatch(/\{\{/);
      expect(callArgs.text).not.toMatch(/\{\{/);
    });
  });
});
