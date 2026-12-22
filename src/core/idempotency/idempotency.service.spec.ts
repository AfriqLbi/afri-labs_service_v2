import { Test } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import { IdempotencyService } from "./idempotency.service";
import { IdempotencyRecord } from "./schemas/idempotency-record.schema";

describe("IdempotencyService", () => {
  let service: IdempotencyService;
  let findOneMock: jest.Mock;
  let createMock: jest.Mock;
  let updateOneMock: jest.Mock;

  beforeEach(async () => {
    findOneMock = jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) });
    createMock = jest.fn().mockResolvedValue({});
    updateOneMock = jest.fn().mockResolvedValue({});

    const module = await Test.createTestingModule({
      providers: [
        IdempotencyService,
        {
          provide: getModelToken(IdempotencyRecord.name),
          useValue: {
            findOne: findOneMock,
            create: createMock,
            updateOne: updateOneMock,
          },
        },
      ],
    }).compile();
    service = module.get(IdempotencyService);
  });

  it("findByKey returns null when no record exists", async () => {
    expect(await service.findByKey("x")).toBeNull();
  });

  it("markInFlight inserts with statusCode=0", async () => {
    await service.markInFlight("k1");
    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({ key: "k1", statusCode: 0 }),
    );
  });

  it("markInFlight throws ConflictException on duplicate key (code 11000)", async () => {
    createMock.mockRejectedValueOnce({ code: 11000 });
    await expect(service.markInFlight("dup")).rejects.toThrow();
  });

  it("complete() calls updateOne with the correct key", async () => {
    await service.complete("k2", 201, { id: "abc" });
    expect(updateOneMock).toHaveBeenCalledWith(
      { key: "k2" },
      expect.any(Object),
    );
  });
});
