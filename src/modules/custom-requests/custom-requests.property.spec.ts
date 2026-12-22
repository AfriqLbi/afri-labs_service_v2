/**
 * Property Tests — CustomRequestsModule
 *
 * Property 4: Price and Measurements Are Immutable After Lock
 *
 * Validates: Requirements 4.6
 *
 * For any CustomRequest with `priceLocked = true`, any PATCH request that
 * includes `lines` SHALL be rejected with HTTP 422 `PRICE_LOCKED`, regardless
 * of the submitted values.
 *
 * For any CustomRequest with `measurementsLocked = true`, any PATCH request
 * that includes `measurements` SHALL be rejected with HTTP 422 `PRICE_LOCKED`,
 * regardless of the submitted values.
 *
 * For any CustomRequest with both `priceLocked = false` AND
 * `measurementsLocked = false`, updates to `lines` and `measurements` SHALL
 * succeed without throwing PRICE_LOCKED.
 */

import 'reflect-metadata';
import fc from 'fast-check';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { UnprocessableEntityException } from '@nestjs/common';

import { CustomRequestsService } from './custom-requests.service';
import { CustomRequest } from './schemas/custom-request.schema';
import { Country } from '../organisation/schemas/country.schema';
import { AuditService } from '../../core/audit/audit.service';
import { ErrorCode } from '../../shared/types/error-codes';
import { ScopeContext } from '../../shared/types/scope-context.types';
import { UpdateCustomRequestDto } from './dto/update-custom-request.dto';

// ─── Constants & helpers ─────────────────────────────────────────────────────

function oid(): string {
  return new Types.ObjectId().toHexString();
}

const FIXED_STORE_ID = oid();
const FIXED_COUNTRY_ID = oid();

/** Build a minimal ScopeContext for a store_manager that can touch the doc. */
function managerCtx(storeId: string = FIXED_STORE_ID): ScopeContext {
  return {
    userId: oid(),
    companyId: oid(),
    countryIds: [FIXED_COUNTRY_ID],
    storeIds: [storeId],
    roles: ['store_manager'],
  };
}

/** Build a CustomRequest document stub with the given lock flags. */
function makeDoc(
  storeId: string,
  priceLocked: boolean,
  measurementsLocked: boolean,
) {
  return {
    _id: new Types.ObjectId(),
    storeId: new Types.ObjectId(storeId),
    countryId: new Types.ObjectId(FIXED_COUNTRY_ID),
    customerId: new Types.ObjectId(oid()),
    guestEmail: null,
    title: 'Bespoke Suit',
    description: 'A tailored suit',
    measurements: new Map<string, number>([['chest_cm', 92]]),
    referenceImageUrls: [],
    budget: null,
    currency: 'NGN',
    status: 'under_review',
    assignedStaffId: null,
    priceLocked,
    measurementsLocked,
    notes: null,
  };
}

/** Assemble a TestingModule and return a ready CustomRequestsService. */
async function buildService(opts: {
  storeId: string;
  priceLocked: boolean;
  measurementsLocked: boolean;
  findOneAndUpdateResult?: unknown;
}): Promise<CustomRequestsService> {
  const doc = makeDoc(opts.storeId, opts.priceLocked, opts.measurementsLocked);

  const module: TestingModule = await Test.createTestingModule({
    providers: [
      CustomRequestsService,
      {
        provide: getModelToken(CustomRequest.name),
        useValue: {
          create: jest.fn(),
          findById: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(doc),
          }),
          find: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue([doc]),
          }),
          findByIdAndUpdate: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(
              opts.findOneAndUpdateResult ?? doc,
            ),
          }),
        },
      },
      {
        provide: getModelToken(Country.name),
        useValue: {
          findById: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue({
              _id: new Types.ObjectId(FIXED_COUNTRY_ID),
              featureFlags: {
                guestCheckoutEnabled: true,
                posEnabled: true,
                customRequestsEnabled: true,
                giftsEnabled: true,
                returnsEnabled: true,
              },
            }),
          }),
        },
      },
      {
        provide: AuditService,
        useValue: { enqueue: jest.fn() },
      },
    ],
  }).compile();

  return module.get<CustomRequestsService>(CustomRequestsService);
}

// ─── Generators ─────────────────────────────────────────────────────────────

/** Any non-empty lines array — values do not matter; presence triggers the check. */
const linesArb = fc.array(
  fc.record({
    description: fc.string({ minLength: 1, maxLength: 80 }),
    qty: fc.integer({ min: 1, max: 100 }),
    unitPrice: fc.integer({ min: 0, max: 10_000_000 }),
    currency: fc.constantFrom('NGN', 'USD', 'GBP'),
  }),
  { minLength: 1, maxLength: 5 },
);

/** Any non-empty measurements map — values do not matter; presence triggers the check. */
const measurementsArb = fc.dictionary(
  fc.string({ minLength: 1, maxLength: 30 }),
  fc.integer({ min: 0, max: 500 }),
  { minKeys: 1, maxKeys: 10 },
);

/** Non-locked fields that must never trigger PRICE_LOCKED, regardless of lock state. */
const safeFieldsArb = fc.record({
  title: fc.option(fc.string({ minLength: 1, maxLength: 120 }), {
    nil: undefined,
  }),
  notes: fc.option(fc.string({ minLength: 0, maxLength: 500 }), {
    nil: undefined,
  }),
});

// ─── Property Tests ──────────────────────────────────────────────────────────

describe(
  'Property 4: Price and Measurements Are Immutable After Lock — Validates: Requirements 4.6',
  () => {
    // ── Property 4a ────────────────────────────────────────────────────────
    it(
      'property: any PATCH with `lines` while priceLocked=true ALWAYS throws ' +
        'HTTP 422 PRICE_LOCKED regardless of submitted values',
      async () => {
        await fc.assert(
          fc.asyncProperty(linesArb, async (lines) => {
            const svc = await buildService({
              storeId: FIXED_STORE_ID,
              priceLocked: true,
              measurementsLocked: false,
            });

            const dto: UpdateCustomRequestDto = { lines };

            let threw = false;
            try {
              await svc.updateRequest(oid(), dto, managerCtx());
            } catch (err) {
              threw = true;
              expect(err).toBeInstanceOf(UnprocessableEntityException);
              const body = (
                err as UnprocessableEntityException
              ).getResponse() as { code: string };
              expect(body.code).toBe(ErrorCode.PRICE_LOCKED);
            }

            return threw;
          }),
          { numRuns: 100 },
        );
      },
    );

    // ── Property 4b ────────────────────────────────────────────────────────
    it(
      'property: any PATCH with `measurements` while measurementsLocked=true ALWAYS throws ' +
        'HTTP 422 PRICE_LOCKED regardless of submitted values',
      async () => {
        await fc.assert(
          fc.asyncProperty(measurementsArb, async (measurements) => {
            const svc = await buildService({
              storeId: FIXED_STORE_ID,
              priceLocked: false,
              measurementsLocked: true,
            });

            const dto: UpdateCustomRequestDto = { measurements };

            let threw = false;
            try {
              await svc.updateRequest(oid(), dto, managerCtx());
            } catch (err) {
              threw = true;
              expect(err).toBeInstanceOf(UnprocessableEntityException);
              const body = (
                err as UnprocessableEntityException
              ).getResponse() as { code: string };
              expect(body.code).toBe(ErrorCode.PRICE_LOCKED);
            }

            return threw;
          }),
          { numRuns: 100 },
        );
      },
    );

    // ── Property 4c ────────────────────────────────────────────────────────
    it(
      'property: when both locks are true, a PATCH carrying both `lines` and `measurements` ' +
        'ALWAYS throws HTTP 422 PRICE_LOCKED (price lock checked first)',
      async () => {
        await fc.assert(
          fc.asyncProperty(
            linesArb,
            measurementsArb,
            async (lines, measurements) => {
              const svc = await buildService({
                storeId: FIXED_STORE_ID,
                priceLocked: true,
                measurementsLocked: true,
              });

              const dto: UpdateCustomRequestDto = { lines, measurements };

              let threw = false;
              try {
                await svc.updateRequest(oid(), dto, managerCtx());
              } catch (err) {
                threw = true;
                expect(err).toBeInstanceOf(UnprocessableEntityException);
                const body = (
                  err as UnprocessableEntityException
                ).getResponse() as { code: string };
                expect(body.code).toBe(ErrorCode.PRICE_LOCKED);
              }

              return threw;
            },
          ),
          { numRuns: 100 },
        );
      },
    );

    // ── Property 4d ────────────────────────────────────────────────────────
    it(
      'property: when priceLocked=false AND measurementsLocked=false, updates to ' +
        '`lines` and `measurements` NEVER throw PRICE_LOCKED',
      async () => {
        await fc.assert(
          fc.asyncProperty(
            linesArb,
            measurementsArb,
            async (lines, measurements) => {
              const doc = makeDoc(FIXED_STORE_ID, false, false);
              const svc = await buildService({
                storeId: FIXED_STORE_ID,
                priceLocked: false,
                measurementsLocked: false,
                findOneAndUpdateResult: doc,
              });

              const dto: UpdateCustomRequestDto = { lines, measurements };

              let priceLockThrown = false;
              try {
                await svc.updateRequest(oid(), dto, managerCtx());
              } catch (err) {
                if (
                  err instanceof UnprocessableEntityException &&
                  (
                    (err as UnprocessableEntityException).getResponse() as {
                      code: string;
                    }
                  ).code === ErrorCode.PRICE_LOCKED
                ) {
                  priceLockThrown = true;
                }
                // Other exceptions (e.g. NOT_FOUND on bad id) are acceptable
                // here and do not constitute a PRICE_LOCKED violation.
              }

              return !priceLockThrown;
            },
          ),
          { numRuns: 100 },
        );
      },
    );

    // ── Property 4e ────────────────────────────────────────────────────────
    it(
      'property: safe fields (title, notes) NEVER trigger PRICE_LOCKED ' +
        'even when priceLocked=true AND measurementsLocked=true',
      async () => {
        await fc.assert(
          fc.asyncProperty(safeFieldsArb, async (safeFields) => {
            const doc = makeDoc(FIXED_STORE_ID, true, true);
            const svc = await buildService({
              storeId: FIXED_STORE_ID,
              priceLocked: true,
              measurementsLocked: true,
              findOneAndUpdateResult: doc,
            });

            // DTO contains only safe fields — no `lines`, no `measurements`
            const dto: UpdateCustomRequestDto = {};
            if (safeFields.title !== undefined) dto.title = safeFields.title;
            if (safeFields.notes !== undefined) dto.notes = safeFields.notes;

            let priceLockThrown = false;
            try {
              await svc.updateRequest(oid(), dto, managerCtx());
            } catch (err) {
              if (
                err instanceof UnprocessableEntityException &&
                (
                  (err as UnprocessableEntityException).getResponse() as {
                    code: string;
                  }
                ).code === ErrorCode.PRICE_LOCKED
              ) {
                priceLockThrown = true;
              }
            }

            return !priceLockThrown;
          }),
          { numRuns: 100 },
        );
      },
    );
  },
);
