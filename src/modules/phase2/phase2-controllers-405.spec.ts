/**
 * No-hard-delete verification for every Phase 2 controller (Task 18.3).
 *
 * Each Phase 2 controller registers explicit DELETE handlers that always
 * throw MethodNotAllowedException (HTTP 405), satisfying the no-hard-delete
 * requirements: 3.5, 4.7 (custom requests / quotes — covered by their own
 * spec), 5.7, 6.7, 7.5, 8.7, 9.8, 11.7.
 */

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

import { HttpStatus, MethodNotAllowedException } from "@nestjs/common";

import { ProductionController } from "../production/production.controller";
import { ShipmentController } from "../delivery/shipment.controller";
import { PosController } from "../pos/pos.controller";
import { ReturnsController } from "../returns/returns.controller";
import { SupportController } from "../support/support.controller";
import { DeliveryController } from "../delivery/delivery.controller";
import { CustomRequestsController } from "../custom-requests/custom-requests.controller";

function expect405(handler: () => unknown): void {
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

function makeController<T>(
  ctor: new (...args: never[]) => T,
  deps: unknown[],
): T {
  return new ctor(...(deps as never[]));
}

describe("Phase 2 controllers return HTTP 405 on DELETE (Task 18.3)", () => {
  it("ProductionController DELETE handler throws 405", () => {
    const controller = makeController(ProductionController, [
      {
        findById: jest.fn(),
        findAll: jest.fn(),
        updateStages: jest.fn(),
        recordQc: jest.fn(),
        cancelJob: jest.fn(),
        assignTailor: jest.fn(),
      },
    ]);
    expect405(() => controller.deleteJob());
  });

  it("ShipmentController DELETE handler throws 405", () => {
    const controller = makeController(ShipmentController, [
      {
        findById: jest.fn(),
        createShipment: jest.fn(),
        updateStatus: jest.fn(),
        addTrackingEvent: jest.fn(),
      },
    ]);
    expect405(() => controller.deleteShipment());
  });

  it("PosController DELETE handler throws 405", () => {
    const controller = makeController(PosController, [
      {
        createPosOrder: jest.fn(),
        listPosOrders: jest.fn(),
        findPosOrderForCaller: jest.fn(),
      },
    ]);
    expect405(() => controller.deletePosOrder());
  });

  it("ReturnsController DELETE handler throws 405", () => {
    const controller = makeController(ReturnsController, [
      {
        createReturn: jest.fn(),
        findAll: jest.fn(),
        findForCaller: jest.fn(),
        approveReturn: jest.fn(),
        receiveItems: jest.fn(),
        inspectItems: jest.fn(),
        resolveReturn: jest.fn(),
      },
    ]);
    expect405(() => controller.deleteReturn());
  });

  it("SupportController DELETE handler throws 405", () => {
    const controller = makeController(SupportController, [
      {
        createTicket: jest.fn(),
        findAll: jest.fn(),
        findForCaller: jest.fn(),
        updateStatus: jest.fn(),
        assignTicket: jest.fn(),
      },
    ]);
    expect405(() => controller.deleteTicket());
  });

  it("DeliveryController DELETE handler throws 405", () => {
    const controller = makeController(DeliveryController, [
      {
        createMethod: jest.fn(),
        findMethods: jest.fn(),
        updateMethod: jest.fn(),
        createZone: jest.fn(),
        updateZone: jest.fn(),
        calculateFee: jest.fn(),
      },
    ]);
    expect405(() => controller.deleteMethod());
  });

  it("CustomRequestsController DELETE handlers throw 405", () => {
    const controller = makeController(CustomRequestsController, [
      {
        findAll: jest.fn(),
        findById: jest.fn(),
        submitRequest: jest.fn(),
        updateRequest: jest.fn(),
        assignStaff: jest.fn(),
        cancelRequest: jest.fn(),
      },
      {
        createQuote: jest.fn(),
        findAllForRequest: jest.fn(),
        findById: jest.fn(),
        sendQuote: jest.fn(),
        acceptQuote: jest.fn(),
        rejectQuote: jest.fn(),
      },
    ]);

    expect405(() => controller.deleteCollection());
    expect405(() => controller.deleteRequest());
    expect405(() => controller.deleteQuotes());
    expect405(() => controller.deleteQuote());
  });
});
