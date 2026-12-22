import { FilterQuery, Model, Document } from 'mongoose';
import { ScopeContext } from '../../shared/types/scope-context.types';

export class ScopedMongooseRepository<T extends Document> {
  constructor(protected readonly model: Model<T>) {}

  async findScoped(
    filter: FilterQuery<T>,
    ctx: ScopeContext,
  ): Promise<T[]> {
    const isSuperAdmin = ctx.roles.includes('super_admin');
    const scopeFilter = isSuperAdmin
      ? {}
      : ({ storeId: { $in: ctx.storeIds } } as FilterQuery<T>);
    return this.model.find({ ...filter, ...scopeFilter }).exec();
  }

  async findOneScoped(
    filter: FilterQuery<T>,
    ctx: ScopeContext,
  ): Promise<T | null> {
    const isSuperAdmin = ctx.roles.includes('super_admin');
    const scopeFilter = isSuperAdmin
      ? {}
      : ({ storeId: { $in: ctx.storeIds } } as FilterQuery<T>);
    return this.model.findOne({ ...filter, ...scopeFilter }).exec();
  }
}
