// @nestjs/jwt must be mocked before any import that transitively pulls it in,
// because its ESM-only dist fails under ts-jest's CJS transform.
jest.mock("@nestjs/jwt", () => ({
  JwtService: class MockJwtService {
    decode(_token: string): unknown {
      return {};
    }
    async verifyAsync(_token: string, _opts?: unknown): Promise<unknown> {
      return {};
    }
  },
  JwtModule: { register: jest.fn() },
}));
import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
  MethodNotAllowedException,
  NotFoundException,
} from "@nestjs/common";
import { Types } from "mongoose";

import { CustomRequestsController } from "./custom-requests.controller";
import { CustomRequestsService } from "./custom-requests.service";
import { QuotesService } from "./quotes.service";
import { CreateCustomRequestDto } from "./dto/create-custom-request.dto";
import { CreateQuoteDto } from "./dto/create-quote.dto";
import { ScopeContext } from "../../shared/types/scope-context.types";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function oid(): string {
  return new Types.ObjectId().toHexString();
}

const storeId = oid();
const outOfScopeStoreId = oid();
const customerId = oid();
const foreignCustomerId = oid();
const crId = oid();
const quoteId = oid();

function makeCtx(
  roles: ScopeContext["roles"],
  overrides: Partial<ScopeContext> = {},
): ScopeContext {
  return {
    userId: customerId,
    companyId: oid(),
    countryIds: [],
    storeIds: [storeId],
    roles,
    ...overrides,
  };
}

function makeRequestDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(crId),
    storeId: new Types.ObjectId(storeId),
    countryId: new Types.ObjectId(oid()),
    customerId: new Types.ObjectId(customerId),
    guestEmail: null,
    title: "Bespoke suit",
    description: "Three-piece suit",
    status: "submitted",
    ...overrides,
  };
}

function makeQuoteDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(quoteId),
    customRequestId: new Types.ObjectId(crId),
    status: "draft",
    version: 1,
    ...overrides,
  };
}

function makeServices() {
  const submittedDtos: CreateCustomRequestDto[] = [];
  const createdQuotes: { dto: CreateQuoteDto; userId: string }[] = [];

  const customRequestsService = {
    submitRequest: async (dto: CreateCustomRequestDto) => {
      submittedDtos.push(dto);
      return makeRequestDoc();
    },
    findAll: async () => [makeRequestDoc()],
    findById: async (id: string) => {
      if (id === crId) return makeRequestDoc();
      throw new NotFoundException(`CustomRequest ${id} not found`);
    },
    updateRequest: async () => makeRequestDoc({ status: "under_review" }),
    assignStaff: async () => makeRequestDoc({ status: "under_review" }),
    cancelRequest: async () => makeRequestDoc({ status: "cancelled" }),
    lock: async () => undefined,
  };

  const quotesService = {
    createQuote: async (dto: CreateQuoteDto, userId: string) => {
      createdQuotes.push({ dto, userId });
      return makeQuoteDoc();
    },
    findAllForRequest: async () => [makeQuoteDoc()],
    findById: async (id: string) => {
      if (id === quoteId) return makeQuoteDoc();
      throw new NotFoundException(`Quote ${id} not found`);
    },
    sendQuote: async () => makeQuoteDoc({ status: "sent" }),
    acceptQuote: async () => ({ orderId: oid(), paymentUrl: "https://pay" }),
    rejectQuote: async () => makeQuoteDoc({ status: "rejected" }),
  };

  return {
    submittedDtos,
    createdQuotes,
    customRequestsService,
    quotesService,
  };
}

function makeController() {
  const services = makeServices();
  const controller = new CustomRequestsController(
    services.customRequestsService as unknown as CustomRequestsService,
    services.quotesService as unknown as QuotesService,
  );
  return { controller, ...services };
}

// ─── Submit ─────────────────────────────────────────────────────────────────

describe("CustomRequestsController.submitRequest", () => {
  it("rejects a guest submission carrying neither customerId nor guestEmail", async () => {
    const { controller } = makeController();
    const dto = {
      storeId,
      countryId: oid(),
      title: "t",
      description: "d",
      currency: "NGN",
    } as CreateCustomRequestDto;

    await expect(controller.submitRequest(dto, null)).rejects.toThrow(
      BadRequestException,
    );
  });

  it("delegates a guest submission that carries guestEmail", async () => {
    const { controller, submittedDtos } = makeController();
    const dto = {
      storeId,
      countryId: oid(),
      guestEmail: "guest@example.com",
      title: "t",
      description: "d",
      currency: "NGN",
    } as CreateCustomRequestDto;

    await controller.submitRequest(dto, null);

    expect(submittedDtos).toHaveLength(1);
    expect(submittedDtos[0].guestEmail).toBe("guest@example.com");
  });

  it("forces customerId from the JWT subject for authenticated customers", async () => {
    const { controller, submittedDtos } = makeController();
    const dto = {
      storeId,
      countryId: oid(),
      title: "t",
      description: "d",
      currency: "NGN",
      customerId: foreignCustomerId,
    } as CreateCustomRequestDto;

    await controller.submitRequest(dto, makeCtx(["customer"]));

    // Client-supplied customerId must not survive — ownership is derived
    // from the token subject (Requirement 3.1).
    expect(submittedDtos[0].customerId).toBe(customerId);
  });
});

// ─── Read access ─────────────────────────────────────────────────────────────

describe("CustomRequestsController.getRequest", () => {
  it("returns the document to staff within the store scope", async () => {
    const { controller } = makeController();
    const doc = await controller.getRequest(crId, makeCtx(["store_staff"]));
    expect(String(doc._id)).toBe(crId);
  });

  it("rejects staff outside the store scope with HTTP 403", async () => {
    const { controller } = makeController();
    const ctx = makeCtx(["store_staff"], {
      storeIds: [outOfScopeStoreId],
    });
    await expect(controller.getRequest(crId, ctx)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it("returns the document to the owning customer", async () => {
    const { controller } = makeController();
    const doc = await controller.getRequest(crId, makeCtx(["customer"]));
    expect(String(doc._id)).toBe(crId);
  });

  it("rejects a customer that does not own the request", async () => {
    const { controller } = makeController();
    const ctx = makeCtx(["customer"], { userId: foreignCustomerId });
    await expect(controller.getRequest(crId, ctx)).rejects.toThrow(
      ForbiddenException,
    );
  });
});

// ─── Quote creation ─────────────────────────────────────────────────────────

describe("CustomRequestsController.createQuote", () => {
  it("defaults storeId/countryId and customRequestId from the parent request", async () => {
    const { controller, createdQuotes } = makeController();
    const dto = {
      lines: [{ description: "d", qty: 1, unitPrice: 1000, currency: "NGN" }],
      currency: "NGN",
      validUntil: new Date(),
    } as unknown as CreateQuoteDto;

    await controller.createQuote(crId, dto, makeCtx(["store_manager"]));

    expect(createdQuotes).toHaveLength(1);
    expect(createdQuotes[0].dto.customRequestId).toBe(crId);
    expect(createdQuotes[0].dto.storeId).toBe(storeId);
    expect(createdQuotes[0].dto.countryId).toBeDefined();
    expect(createdQuotes[0].userId).toBe(customerId);
  });
});

// ─── Quote lifecycle routes ──────────────────────────────────────────────────

describe("CustomRequestsController quote lifecycle routes", () => {
  it("returns HTTP 404 when the quote does not belong to the route CustomRequest", async () => {
    const { controller } = makeController();
    const otherCrId = oid();
    await expect(controller.sendQuote(otherCrId, quoteId)).rejects.toThrow(
      NotFoundException,
    );
  });

  it("sends, accepts and rejects quotes bound to the route CustomRequest", async () => {
    const { controller } = makeController();

    await expect(controller.sendQuote(crId, quoteId)).resolves.toMatchObject({
      status: "sent",
    });

    await expect(
      controller.acceptQuote(crId, quoteId, makeCtx(["customer"])),
    ).resolves.toMatchObject({ orderId: expect.any(String) });

    await expect(
      controller.rejectQuote(crId, quoteId, makeCtx(["customer"])),
    ).resolves.toMatchObject({ status: "rejected" });
  });

  it("blocks accept/reject by a customer that does not own the parent request", async () => {
    const { controller } = makeController();
    const ctx = makeCtx(["customer"], { userId: foreignCustomerId });

    await expect(controller.acceptQuote(crId, quoteId, ctx)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(controller.rejectQuote(crId, quoteId, ctx)).rejects.toThrow(
      ForbiddenException,
    );
  });
});

// ─── No-hard-delete (HTTP 405) ───────────────────────────────────────────────

describe("CustomRequestsController DELETE handlers return HTTP 405", () => {
  it("throws MethodNotAllowedException (405) for every DELETE path", () => {
    const { controller } = makeController();

    const handlers: Array<() => never> = [
      () => controller.deleteCollection(),
      () => controller.deleteRequest(),
      () => controller.deleteQuotes(),
      () => controller.deleteQuote(),
    ];

    for (const handler of handlers) {
      try {
        handler();
        fail("expected MethodNotAllowedException");
      } catch (err) {
        expect(err).toBeInstanceOf(MethodNotAllowedException);
        expect((err as MethodNotAllowedException).getStatus()).toBe(
          HttpStatus.METHOD_NOT_ALLOWED,
        );
      }
    }
  });
});
