import { Injectable, Scope } from '@nestjs/common';
import { ScopeContext } from '../../shared/types/scope-context.types';

@Injectable({ scope: Scope.REQUEST })
export class ScopeContextProvider {
  private _context: ScopeContext | null = null;

  set(context: ScopeContext): void {
    this._context = context;
  }

  get(): ScopeContext | null {
    return this._context;
  }
}
