import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Request } from 'express';
import { ScopeContext } from '../../shared/types/scope-context.types';

export const CurrentUser = createParamDecorator(
  (
    _data: unknown,
    ctx: ExecutionContext,
  ): ScopeContext | null => {
    const request = ctx
      .switchToHttp()
      .getRequest<Request & { scopeContext?: ScopeContext }>();
    return request.scopeContext ?? null;
  },
);
