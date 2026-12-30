import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import { Request, Response } from "express";
import { Error as MongooseError } from "mongoose";
import { requestContextStorage } from "../logging/request-id.middleware";
import {
  ErrorCode,
  ErrorDetail,
  ErrorResponse,
} from "../../shared/types/error-codes";

function getRequestId(): string {
  const store = requestContextStorage.getStore();
  return store?.requestId ?? "unknown";
}

function extractValidationDetails(response: unknown): ErrorDetail[] {
  if (
    response !== null &&
    typeof response === "object" &&
    "message" in response &&
    Array.isArray((response as { message: unknown }).message)
  ) {
    const messages = (response as { message: string[] }).message;
    return messages.map((msg) => {
      const colonIdx = msg.indexOf(" ");
      return {
        field: colonIdx > 0 ? msg.substring(0, colonIdx) : "unknown",
        message: msg,
      };
    });
  }
  return [];
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);
  private readonly isProduction: boolean;

  constructor() {
    this.isProduction = process.env["APP_ENV"] === "production";
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const requestId = getRequestId();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code: string = ErrorCode.INTERNAL_ERROR;
    let message = "An unexpected error occurred";
    let details: ErrorDetail[] = [];

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      code = this.statusToCode(status);
      message =
        typeof exceptionResponse === "string"
          ? exceptionResponse
          : ((exceptionResponse as { message?: string }).message ??
            exception.message);

      if (status === HttpStatus.BAD_REQUEST) {
        details = extractValidationDetails(exceptionResponse);
        if (details.length > 0) {
          code = ErrorCode.VALIDATION_ERROR;
        }
      }

      // Log 5xx HttpExceptions as errors
      if (status >= 500) {
        this.logger.error(
          `[${requestId}] ${request.method} ${request.url} → ${status}: ${message}`,
          exception instanceof Error ? exception.stack : undefined,
        );
      }
    } else if (exception instanceof MongooseError.ValidationError) {
      status = HttpStatus.BAD_REQUEST;
      code = ErrorCode.VALIDATION_ERROR;
      message = "Validation failed";
      details = Object.entries(exception.errors).map(([field, err]) => ({
        field,
        message: err.message,
      }));
    } else if (exception instanceof Error) {
      // Always log unexpected errors with full stack regardless of environment
      this.logger.error(
        `[${requestId}] UNHANDLED ${request.method} ${request.url}: ${exception.message}`,
        exception.stack,
      );
      message = exception.message;
    }

    const body: ErrorResponse = {
      code,
      message,
      details,
      requestId,
    };

    response.status(status).json(body);
  }

  private statusToCode(status: number): string {
    switch (status) {
      case HttpStatus.BAD_REQUEST:
        return ErrorCode.VALIDATION_ERROR;
      case HttpStatus.UNAUTHORIZED:
        return ErrorCode.UNAUTHORIZED;
      case HttpStatus.FORBIDDEN:
        return ErrorCode.FORBIDDEN;
      case HttpStatus.NOT_FOUND:
        return ErrorCode.NOT_FOUND;
      case HttpStatus.CONFLICT:
        return ErrorCode.CONFLICT;
      default:
        return ErrorCode.INTERNAL_ERROR;
    }
  }
}
