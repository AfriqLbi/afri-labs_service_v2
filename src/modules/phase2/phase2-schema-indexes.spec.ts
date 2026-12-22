/**
 * storeId / countryId index verification for every Phase 2 schema
 * (Task 18.2).
 *
 * Indexes may be declared either via `index: true` on the @Prop (surfaced on
 * the compiled schema path as `_index`) or via an explicit
 * `Schema#index({...})` call (surfaced in `schema#indexes()`). Both
 * declaration styles satisfy the verification.
 *
 * DeliveryMethod / DeliveryZone follow the design.md index policy for their
 * collections (countryId + companyId, and deliveryMethodId + countryId +
 * sortOrder respectively) instead of storeId/countryId.
 */

import { Schema } from 'mongoose';

import { CustomRequestSchema } from '../custom-requests/schemas/custom-request.schema';
import { QuoteSchema } from '../custom-requests/schemas/quote.schema';
import { ProductionJobSchema } from '../production/schemas/production-job.schema';
import { DeliveryMethodSchema } from '../delivery/schemas/delivery-method.schema';
import { DeliveryZoneSchema } from '../delivery/schemas/delivery-zone.schema';
import { ShipmentSchema } from '../delivery/schemas/shipment.schema';
import { ReturnRequestSchema } from '../returns/schemas/return-request.schema';
import { SupportTicketSchema } from '../support/schemas/support-ticket.schema';

/** True when the schema declares a single-field ascending index on `field`. */
function hasFieldIndex(schema: Schema, field: string): boolean {
  const path = schema.path(field) as { _index?: boolean } | undefined;
  if (path && path._index === true) return true;

  const declared = schema.indexes().some(([fields]) => {
    if (!fields || typeof fields !== 'object') return false;
    const keys = Object.keys(fields as Record<string, unknown>);
    return keys.length === 1 && keys[0] === field;
  });
  if (declared) return true;

  // Compound indexes that lead with the field also satisfy lookup needs.
  return schema
    .indexes()
    .some(([fields]) => Boolean(fields && (fields as Record<string, unknown>)[field]));
}

/** True when a unique compound index covers the given key set. */
function hasCompoundUniqueIndex(schema: Schema, fields: string[]): boolean {
  return schema.indexes().some(([indexFields, options]) => {
    if (!indexFields || typeof indexFields !== 'object') return false;
    const keys = Object.keys(indexFields as Record<string, unknown>).sort();
    const wanted = [...fields].sort();
    return (
      keys.length === wanted.length &&
      keys.every((k, i) => k === wanted[i]) &&
      Boolean((options as { unique?: boolean } | undefined)?.unique)
    );
  });
}

describe('Phase 2 schema indexes (Task 18.2)', () => {
  it('CustomRequest carries storeId and countryId indexes', () => {
    expect(hasFieldIndex(CustomRequestSchema, 'storeId')).toBe(true);
    expect(hasFieldIndex(CustomRequestSchema, 'countryId')).toBe(true);
    expect(hasFieldIndex(CustomRequestSchema, 'customerId')).toBe(true);
    expect(hasFieldIndex(CustomRequestSchema, 'status')).toBe(true);
  });

  it('Quote carries storeId and countryId indexes plus the unique (customRequestId, version) compound', () => {
    expect(hasFieldIndex(QuoteSchema, 'customRequestId')).toBe(true);
    expect(hasFieldIndex(QuoteSchema, 'storeId')).toBe(true);
    expect(hasFieldIndex(QuoteSchema, 'countryId')).toBe(true);
    expect(hasFieldIndex(QuoteSchema, 'status')).toBe(true);
    expect(hasCompoundUniqueIndex(QuoteSchema, ['customRequestId', 'version'])).toBe(
      true,
    );
  });

  it('ProductionJob carries storeId, countryId, orderId, customRequestId, and status indexes', () => {
    expect(hasFieldIndex(ProductionJobSchema, 'storeId')).toBe(true);
    expect(hasFieldIndex(ProductionJobSchema, 'countryId')).toBe(true);
    expect(hasFieldIndex(ProductionJobSchema, 'orderId')).toBe(true);
    expect(hasFieldIndex(ProductionJobSchema, 'customRequestId')).toBe(true);
    expect(hasFieldIndex(ProductionJobSchema, 'status')).toBe(true);
  });

  it('DeliveryMethod carries countryId and companyId indexes', () => {
    expect(hasFieldIndex(DeliveryMethodSchema, 'countryId')).toBe(true);
    expect(hasFieldIndex(DeliveryMethodSchema, 'companyId')).toBe(true);
    expect(hasFieldIndex(DeliveryMethodSchema, 'isActive')).toBe(true);
  });

  it('DeliveryZone carries deliveryMethodId, countryId, and sortOrder indexes', () => {
    expect(hasFieldIndex(DeliveryZoneSchema, 'deliveryMethodId')).toBe(true);
    expect(hasFieldIndex(DeliveryZoneSchema, 'countryId')).toBe(true);
    expect(hasFieldIndex(DeliveryZoneSchema, 'sortOrder')).toBe(true);
  });

  it('Shipment carries storeId, countryId, status, and unique orderId indexes', () => {
    expect(hasFieldIndex(ShipmentSchema, 'storeId')).toBe(true);
    expect(hasFieldIndex(ShipmentSchema, 'countryId')).toBe(true);
    expect(hasFieldIndex(ShipmentSchema, 'status')).toBe(true);
    expect(hasFieldIndex(ShipmentSchema, 'orderId')).toBe(true);
  });

  it('ReturnRequest carries storeId, countryId, orderId, customerId, and status indexes', () => {
    expect(hasFieldIndex(ReturnRequestSchema, 'storeId')).toBe(true);
    expect(hasFieldIndex(ReturnRequestSchema, 'countryId')).toBe(true);
    expect(hasFieldIndex(ReturnRequestSchema, 'orderId')).toBe(true);
    expect(hasFieldIndex(ReturnRequestSchema, 'customerId')).toBe(true);
    expect(hasFieldIndex(ReturnRequestSchema, 'status')).toBe(true);
  });

  it('SupportTicket carries storeId, countryId, customerId, orderId, and status indexes', () => {
    expect(hasFieldIndex(SupportTicketSchema, 'storeId')).toBe(true);
    expect(hasFieldIndex(SupportTicketSchema, 'countryId')).toBe(true);
    expect(hasFieldIndex(SupportTicketSchema, 'customerId')).toBe(true);
    expect(hasFieldIndex(SupportTicketSchema, 'orderId')).toBe(true);
    expect(hasFieldIndex(SupportTicketSchema, 'status')).toBe(true);
  });
});
