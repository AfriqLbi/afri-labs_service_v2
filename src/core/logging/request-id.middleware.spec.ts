import {
  RequestIdMiddleware,
  requestContextStorage,
} from "./request-id.middleware";
import { Request, Response } from "express";

function mockReq(headers: Record<string, string> = {}): Request {
  return { headers, method: "GET" } as unknown as Request;
}
function mockRes(): Response {
  return { setHeader: jest.fn() } as unknown as Response;
}

describe("RequestIdMiddleware", () => {
  const mw = new RequestIdMiddleware();

  it("generates a UUID v4 when X-Request-Id is absent", (done) => {
    mw.use(mockReq(), mockRes(), () => {
      const store = requestContextStorage.getStore();
      expect(store?.requestId).toMatch(/^[0-9a-f-]{36}$/);
      done();
    });
  });

  it("preserves a supplied X-Request-Id value", (done) => {
    mw.use(mockReq({ "x-request-id": "my-id" }), mockRes(), () => {
      expect(requestContextStorage.getStore()?.requestId).toBe("my-id");
      done();
    });
  });

  it("sets X-Request-Id on the response", (done) => {
    const res = mockRes();
    mw.use(mockReq(), res, () => {
      expect(res.setHeader as jest.Mock).toHaveBeenCalledWith(
        "X-Request-Id",
        expect.any(String),
      );
      done();
    });
  });
});
