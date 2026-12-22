import { BadRequestException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { getQueueToken } from "@nestjs/bullmq";

import { QUEUE_NAMES } from "../../core/queues/queue-names";
import {
  NotificationsService,
  SEND_EMAIL_JOB_NAME,
  SendEmailJobData,
} from "./notifications.service";
import { ErrorCode } from "../../shared/types/error-codes";

/**
 * Task 26.3 — unit tests for NotificationsService.enqueueEmail().
 *
 * Covers the four behaviours required by the task brief:
 *   1. happy path — one queue.add with job name 'send-email', the full
 *      SendEmailJobData payload (including optional storeId/countryId), and
 *      options { jobId: idempotencyKey, removeOnComplete: true, attempts: 5 },
 *      returning { queued: true, jobId }.
 *   2. defaults — omitted storeId/countryId are simply absent from payload.
 *   3. validation — blank templateType / recipientEmail / idempotencyKey and
 *      an unknown templateType each reject with BadRequestException coded
 *      VALIDATION_ERROR, with zero queue adds.
 *   4. resilience — a rejecting queue.add never rejects enqueueEmail().
 */
describe("NotificationsService.enqueueEmail (Task 26.3)", () => {
  const baseInput = {
    templateType: "order_paid",
    recipientEmail: "guest@example.com",
    data: { orderId: "order-1", orderNumber: "LAB-20240101-0001" },
    idempotencyKey: "order_paid:order-1",
  };

  async function expectValidationError(
    promise: Promise<unknown>,
  ): Promise<void> {
    let err: unknown = null;
    try {
      await promise;
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(BadRequestException);
    const response = (err as BadRequestException).getResponse() as {
      code?: string;
    };
    expect(response.code).toBe(ErrorCode.VALIDATION_ERROR);
  }

  async function buildService(
    addMock: jest.Mock,
  ): Promise<NotificationsService> {
    const moduleRef = await Test.createTestingModule({
      providers: [
        NotificationsService,
        {
          provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
          useValue: { add: addMock },
        },
      ],
    }).compile();

    return moduleRef.get(NotificationsService);
  }

  it("enqueues one send-email job carrying the full payload and 5-attempt options", async () => {
    const addMock = jest.fn().mockResolvedValue(undefined);
    const service = await buildService(addMock);

    const result = await service.enqueueEmail({
      ...baseInput,
      storeId: "507f1f77bcf86cd799439011",
      countryId: "507f1f77bcf86cd799439012",
    });

    expect(addMock).toHaveBeenCalledTimes(1);

    const [jobName, payload, options] = addMock.mock.calls[0] as [
      string,
      SendEmailJobData,
      Record<string, unknown>,
    ];
    expect(jobName).toBe(SEND_EMAIL_JOB_NAME);
    expect(jobName).toBe("send-email");
    expect(payload).toEqual({
      templateType: "order_paid",
      recipientEmail: "guest@example.com",
      data: baseInput.data,
      idempotencyKey: "order_paid:order-1",
      storeId: "507f1f77bcf86cd799439011",
      countryId: "507f1f77bcf86cd799439012",
    });
    expect(options).toEqual({
      jobId: baseInput.idempotencyKey,
      removeOnComplete: true,
      attempts: 5,
    });
    expect(result).toEqual({ queued: true, jobId: baseInput.idempotencyKey });
  });

  it("omits storeId and countryId from the payload when not supplied", async () => {
    const addMock = jest.fn().mockResolvedValue(undefined);
    const service = await buildService(addMock);

    await service.enqueueEmail({ ...baseInput });

    expect(addMock).toHaveBeenCalledTimes(1);
    const payload = addMock.mock.calls[0][1] as SendEmailJobData;
    expect(payload).not.toHaveProperty("storeId");
    expect(payload).not.toHaveProperty("countryId");
    expect(payload.templateType).toBe("order_paid");
    expect(payload.idempotencyKey).toBe(baseInput.idempotencyKey);
  });

  it("throws VALIDATION_ERROR before any queue add when templateType is blank", async () => {
    const addMock = jest.fn();
    const service = await buildService(addMock);

    await expectValidationError(
      service.enqueueEmail({ ...baseInput, templateType: "" }),
    );

    await expectValidationError(
      service.enqueueEmail({ ...baseInput, templateType: "   " }),
    );

    expect(addMock).not.toHaveBeenCalled();
  });

  it("throws VALIDATION_ERROR for an unsupported templateType", async () => {
    const addMock = jest.fn();
    const service = await buildService(addMock);

    await expectValidationError(
      service.enqueueEmail({
        ...baseInput,
        templateType: "not_a_real_template",
      }),
    );

    expect(addMock).not.toHaveBeenCalled();
  });

  it("throws VALIDATION_ERROR before any queue add when recipientEmail or idempotencyKey is blank", async () => {
    const addMock = jest.fn();
    const service = await buildService(addMock);

    await expectValidationError(
      service.enqueueEmail({ ...baseInput, recipientEmail: "" }),
    );

    await expectValidationError(
      service.enqueueEmail({ ...baseInput, idempotencyKey: "" }),
    );

    expect(addMock).not.toHaveBeenCalled();
  });

  it("resolves even when the underlying queue add rejects", async () => {
    const addMock = jest.fn().mockRejectedValue(new Error("redis unavailable"));
    const service = await buildService(addMock);

    await expect(service.enqueueEmail({ ...baseInput })).resolves.toEqual({
      queued: true,
      jobId: baseInput.idempotencyKey,
    });

    expect(addMock).toHaveBeenCalledTimes(1);
  });
});
