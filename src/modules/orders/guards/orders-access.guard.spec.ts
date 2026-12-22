// @nestjs/jwt must be mocked before any import that transitively pulls it in,
// because its ESM-only dist fails under ts-jest's CJS transform.
jest.mock('@nestjs/jwt', () => ({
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

import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { TokenExpiredError } from 'jsonwebtoken';

import {
  OptionalOrderAuthGuard,
  OrderReadAccessGuard,
  OrderWriteAccessGuard,
} from './orders-access.guard';
import { ErrorCode } from '../../../shared/types/error-codes';

interface MockRequest {
  method: string;
  headers: Record<string, string>;
  guestUser?: { orderId: string; guestToken: string };
  scopeContext?: Record<string, unknown>;
  user?: unknown;
}

function makeContext(method: string, token: string | null): {
  ctx: ExecutionContext;
  request: MockRequest;
} {
  const request: MockRequest = {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  };
  const ctx = {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { ctx, request };
}

const ACCESS_PAYLOAD = {
  type: 'access',
  sub: 'user-1',
  companyId: 'company-1',
  countryIds: ['country-1'],
  storeIds: ['store-1'],
  roles: ['customer'],
};

describe('Orders access guards (Task 21.4 / Requirements 13.3, 13.4)', () => {
  let jwtService: JwtService;
  let configService: ConfigService;
  let decodeMock: jest.Mock;
  let verifyMock: jest.Mock;

  beforeEach(() => {
    jwtService = new (
      require('@nestjs/jwt').JwtService as new () => JwtService
    )();
    decodeMock = jest.fn();
    verifyMock = jest.fn();
    (jwtService as unknown as { decode: jest.Mock }).decode = decodeMock;
    (jwtService as unknown as {
      verifyAsync: jest.Mock;
    }).verifyAsync = verifyMock;

    configService = { get: jest.fn().mockReturnValue('secret') } as unknown as ConfigService;
  });

  // ─── OrderReadAccessGuard ─────────────────────────────────────────────────

  describe('OrderReadAccessGuard', () => {
    let guard: OrderReadAccessGuard;

    beforeEach(() => {
      guard = new OrderReadAccessGuard(jwtService, configService);
    });

    it('rejects requests without a token with HTTP 401', async () => {
      const { ctx } = makeContext('GET', null);
      await expect(guard.canActivate(ctx)).rejects.toMatchObject({
        status: 401,
        response: { code: ErrorCode.UNAUTHORIZED },
      });
    });

    it('returns 401 GUEST_TOKEN_EXPIRED for an expired guest JWT', async () => {
      decodeMock.mockReturnValue({ type: 'guest' });
      verifyMock.mockRejectedValue(new TokenExpiredError('jwt expired', new Date()));

      const { ctx } = makeContext('GET', 'expired-guest-token');

      await expect(guard.canActivate(ctx)).rejects.toMatchObject({
        status: 401,
        response: { code: ErrorCode.GUEST_TOKEN_EXPIRED },
      });
    });

    it('returns 401 UNAUTHORIZED (not GUEST_TOKEN_EXPIRED) for an expired access JWT', async () => {
      decodeMock.mockReturnValue({ type: 'access' });
      verifyMock.mockRejectedValue(new TokenExpiredError('jwt expired', new Date()));

      const { ctx } = makeContext('GET', 'expired-access-token');

      await expect(guard.canActivate(ctx)).rejects.toMatchObject({
        status: 401,
        response: { code: ErrorCode.UNAUTHORIZED },
      });
    });

    it('attaches guestUser for a valid guest JWT on GET', async () => {
      decodeMock.mockReturnValue({ type: 'guest' });
      verifyMock.mockResolvedValue({
        type: 'guest',
        sub: 'order-1',
        guestToken: 'raw-guest-uuid',
      });

      const { ctx, request } = makeContext('GET', 'guest-token');

      expect(await guard.canActivate(ctx)).toBe(true);
      expect(request.guestUser).toEqual({
        orderId: 'order-1',
        guestToken: 'raw-guest-uuid',
      });
      expect(request.scopeContext).toBeUndefined();
    });

    it('rejects a guest JWT on a non-GET method with HTTP 403', async () => {
      decodeMock.mockReturnValue({ type: 'guest' });
      verifyMock.mockResolvedValue({
        type: 'guest',
        sub: 'order-1',
        guestToken: 'raw-guest-uuid',
      });

      const { ctx } = makeContext('PATCH', 'guest-token');

      await expect(guard.canActivate(ctx)).rejects.toMatchObject({
        status: 403,
        response: { code: ErrorCode.FORBIDDEN },
      });
    });

    it('attaches scopeContext for a valid access JWT', async () => {
      decodeMock.mockReturnValue({ type: 'access' });
      verifyMock.mockResolvedValue(ACCESS_PAYLOAD);

      const { ctx, request } = makeContext('GET', 'access-token');

      expect(await guard.canActivate(ctx)).toBe(true);
      expect(request.scopeContext).toMatchObject({
        userId: 'user-1',
        storeIds: ['store-1'],
        roles: ['customer'],
      });
      expect(request.guestUser).toBeUndefined();
    });
  });

  // ─── OrderWriteAccessGuard ────────────────────────────────────────────────

  describe('OrderWriteAccessGuard', () => {
    let guard: OrderWriteAccessGuard;

    beforeEach(() => {
      guard = new OrderWriteAccessGuard(jwtService, configService);
    });

    it('rejects requests without a token with HTTP 401', async () => {
      const { ctx } = makeContext('PATCH', null);
      await expect(guard.canActivate(ctx)).rejects.toMatchObject({
        status: 401,
      });
    });

    it('rejects a guest JWT with HTTP 403 (guest tokens are read-only)', async () => {
      decodeMock.mockReturnValue({ type: 'guest' });
      verifyMock.mockResolvedValue({
        type: 'guest',
        sub: 'order-1',
        guestToken: 'raw-guest-uuid',
      });

      const { ctx } = makeContext('PATCH', 'guest-token');

      await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
    });

    it('attaches scopeContext for a valid access JWT', async () => {
      decodeMock.mockReturnValue({ type: 'access' });
      verifyMock.mockResolvedValue({
        ...ACCESS_PAYLOAD,
        roles: ['store_manager'],
      });

      const { ctx, request } = makeContext('PATCH', 'access-token');

      expect(await guard.canActivate(ctx)).toBe(true);
      expect(request.scopeContext).toMatchObject({
        userId: 'user-1',
        roles: ['store_manager'],
      });
    });
  });

  // ─── OptionalOrderAuthGuard (POST /orders — guest checkout allowed) ───────

  describe('OptionalOrderAuthGuard', () => {
    let guard: OptionalOrderAuthGuard;

    beforeEach(() => {
      guard = new OptionalOrderAuthGuard(jwtService, configService);
    });

    it('allows requests without a token (anonymous guest checkout)', async () => {
      const { ctx } = makeContext('POST', null);
      expect(await guard.canActivate(ctx)).toBe(true);
    });

    it('rejects a guest JWT with HTTP 403 (order creation is a write)', async () => {
      decodeMock.mockReturnValue({ type: 'guest' });
      verifyMock.mockResolvedValue({
        type: 'guest',
        sub: 'order-1',
        guestToken: 'raw-guest-uuid',
      });

      const { ctx } = makeContext('POST', 'guest-token');

      await expect(guard.canActivate(ctx)).rejects.toMatchObject({
        status: 403,
        response: { code: ErrorCode.FORBIDDEN },
      });
    });

    it('attaches scopeContext for a valid access JWT', async () => {
      decodeMock.mockReturnValue({ type: 'access' });
      verifyMock.mockResolvedValue(ACCESS_PAYLOAD);

      const { ctx, request } = makeContext('POST', 'access-token');

      expect(await guard.canActivate(ctx)).toBe(true);
      expect(request.scopeContext).toMatchObject({ userId: 'user-1' });
    });
  });
});
