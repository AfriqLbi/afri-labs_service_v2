import { Test } from "@nestjs/testing";
import { getQueueToken } from "@nestjs/bullmq";
import { AuditService } from "./audit.service";
import { QUEUE_NAMES } from "../queues/queue-names";

describe("AuditService", () => {
  let service: AuditService;
  let addMock: jest.Mock;

  beforeEach(async () => {
    addMock = jest.fn().mockResolvedValue({});
    const module = await Test.createTestingModule({
      providers: [
        AuditService,
        {
          provide: getQueueToken(QUEUE_NAMES.AUDIT),
          useValue: { add: addMock },
        },
      ],
    }).compile();
    service = module.get(AuditService);
  });

  it("enqueue() does not throw", () => {
    expect(() =>
      service.enqueue({
        entity: "Order",
        entityId: "1",
        action: "order_status_changed",
        actorId: "u1",
      }),
    ).not.toThrow();
  });

  it("enqueue() calls queue.add with write-audit-log", () => {
    service.enqueue({
      entity: "Store",
      entityId: "2",
      action: "settings_changed",
      actorId: "u2",
    });
    expect(addMock).toHaveBeenCalledWith(
      "write-audit-log",
      expect.objectContaining({ entity: "Store" }),
    );
  });

  it("enqueue() does not block when queue throws", async () => {
    addMock.mockRejectedValueOnce(new Error("Redis down"));
    // Fire-and-forget: enqueue must not throw even when the queue rejects
    expect(() =>
      service.enqueue({
        entity: "Price",
        entityId: "3",
        action: "price_changed",
        actorId: "u3",
      }),
    ).not.toThrow();
    // Drain the microtask queue so the internal .catch() runs before Jest checks
    await Promise.resolve();
  });
});
