import { HttpException, HttpStatus, ArgumentsHost } from "@nestjs/common";
import { HttpExceptionFilter } from "./http-exception.filter";

function createHost(statusFn: jest.Mock, jsonFn: jest.Mock): ArgumentsHost {
  return {
    switchToHttp: () => ({
      getResponse: () => ({ status: statusFn, json: jsonFn }),
      getRequest: () => ({ headers: {} }),
    }),
  } as unknown as ArgumentsHost;
}

describe("HttpExceptionFilter", () => {
  let filter: HttpExceptionFilter;
  let statusMock: jest.Mock;
  let jsonMock: jest.Mock;

  beforeEach(() => {
    filter = new HttpExceptionFilter();
    jsonMock = jest.fn();
    statusMock = jest.fn().mockReturnValue({ json: jsonMock });
  });

  it("returns standard { code, message, details, requestId } shape for HttpException", () => {
    filter.catch(
      new HttpException("Not found", HttpStatus.NOT_FOUND),
      createHost(statusMock, jsonMock),
    );
    expect(statusMock).toHaveBeenCalledWith(404);
    const body = jsonMock.mock.calls[0][0];
    expect(body).toHaveProperty("code");
    expect(body).toHaveProperty("message");
    expect(body).toHaveProperty("details");
    expect(body).toHaveProperty("requestId");
    expect(Array.isArray(body.details)).toBe(true);
  });

  it("returns HTTP 500 for unhandled Error", () => {
    filter.catch(new Error("boom"), createHost(statusMock, jsonMock));
    expect(statusMock).toHaveBeenCalledWith(500);
    const body = jsonMock.mock.calls[0][0];
    expect(body.code).toBe("INTERNAL_ERROR");
  });

  it("extracts per-field details for 400 validation errors", () => {
    filter.catch(
      new HttpException(
        { message: ["email must be a valid email", "name must not be empty"] },
        400,
      ),
      createHost(statusMock, jsonMock),
    );
    const body = jsonMock.mock.calls[0][0];
    expect(body.details.length).toBeGreaterThan(0);
  });

  it("always includes requestId string in response", () => {
    filter.catch(
      new HttpException("Forbidden", 403),
      createHost(statusMock, jsonMock),
    );
    const body = jsonMock.mock.calls[0][0];
    expect(typeof body.requestId).toBe("string");
  });

  it("never includes stack trace in response body", () => {
    filter.catch(new Error("Raw error"), createHost(statusMock, jsonMock));
    const body = jsonMock.mock.calls[0][0];
    expect(body).not.toHaveProperty("stack");
  });
});
