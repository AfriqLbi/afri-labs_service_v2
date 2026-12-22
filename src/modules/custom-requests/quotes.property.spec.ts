/**
 * Property Tests — QuotesService
 *
 * Property 2: Quote Version Is Monotonically Increasing
 *   For any `customRequestId`, the sequence of Quote `version` values must be
 *   a strictly increasing sequence of positive integers with no gaps.
 *   The createQuote algorithm uses MAX(version)+1.
 *   Validates: Requirement 4.1
 *
 * Property 3: At Most One Sent Quote Per CustomRequest
 *   After any sequence of createQuote + sendQuote operations, there should be
 *   at most one Quote with `status = 'sent'` per `customRequestId`.
 *   sendQuote supersedes any previous sent quote via updateMany.
 *   Validates: Requirement 4.3
 */

import 'reflect-metadata';
import fc from 'fast-check';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';

import { QuotesService } from './quotes.service';
import { Quote } from './schemas/quote.schema';
import { CustomRequest } from './schemas/custom-request.schema';
import { Order } from '../orders/schemas/order.schema';
import { Store } from '../organisation/schemas/store.schema';
import { User } from '../auth/schemas/user.schema';
import { QUEUE_NAMES } from '../../core/queues/queue-names';
import { PaymentsService } from '../payments/payments.service';
import { OrderNumberService } from '../orders/order-number.service';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function oid(): Types.ObjectId {
  return new Types.ObjectId();
}

function oidStr(): string {
  return new Types.ObjectId().toHexString();
}

/** Build a minimal Quote document stub. */
function makeQuoteDoc(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    _id: oid(),
    customRequestId: oid(),
    storeId: oid(),
    countryId: oid(),
    version: 1,
    lines: [],
    deliveryFee: 0,
    total: 1000,
    currency: 'NGN',
    validUntil: new Date(Date.now() + 86_400_000),
    status: 'draft',
    notes: null,
    createdBy: oid(),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

/** Build a minimal CustomRequest document stub. */
function makeCustomRequestDoc() {
  return {
    _id: oid(),
    storeId: oid(),
    countryId: oid(),
    customerId: null,
    guestEmail: 'buyer@example.com',
    title: 'Test Request',
    description: 'A test request',
    measurements: new Map(),
    referenceImageUrls: [],
    budget: null,
    currency: 'NGN',
    status: 'under_review',
    assignedStaffId: null,
    priceLocked: false,
    measurementsLocked: false,
    notes: null,
  };
}

// ─── Service factory ─────────────────────────────────────────────────────────

/**
 * Build a QuotesService backed by mocked Mongoose models.
 *
 * @param quoteModelOverrides  Partial mock overrides for the Quote model.
 * @param customRequestDoc     The CustomRequest document returned by findById.
 */
async function buildService(opts: {
  quoteModelOverrides?: Partial<Record<string, unknown>>;
  customRequestDoc?: ReturnType<typeof makeCustomRequestDoc>;
}): Promise<QuotesService> {
  const customRequestDoc = opts.customRequestDoc ?? makeCustomRequestDoc();

  const quoteModelMock = {
    create: jest.fn(),
    findOne: jest.fn(),
    findById: jest.fn(),
    find: jest.fn(),
    updateMany: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    db: {
      startSession: jest.fn().mockResolvedValue({
        withTransaction: jest.fn().mockImplementation((fn: () => Promise<unknown>) => fn()),
        endSession: jest.fn().mockResolvedValue(undefined),
      }),
    },
    ...(opts.quoteModelOverrides ?? {}),
  };

  const module: TestingModule = await Test.createTestingModule({
    providers: [
      QuotesService,
      {
        provide: getModelToken(Quote.name),
        useValue: quoteModelMock,
      },
      {
        provide: getModelToken(CustomRequest.name),
        useValue: {
          findById: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(customRequestDoc),
          }),
          findByIdAndUpdate: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue({
              ...customRequestDoc,
              status: 'quote_sent',
            }),
          }),
        },
      },
      {
        provide: getModelToken(Order.name),
        useValue: {
          create: jest.fn().mockResolvedValue([{ _id: oid() }]),
        },
      },
      {
        provide: getModelToken(Store.name),
        useValue: {
          findById: jest.fn().mockReturnValue({
            session: jest.fn().mockReturnThis(),
            exec: jest.fn().mockResolvedValue({ code: 'TST' }),
          }),
        },
      },
      {
        provide: getModelToken(User.name),
        useValue: {
          findById: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(null),
          }),
        },
      },
      {
        provide: getQueueToken(QUEUE_NAMES.QUOTES),
        useValue: { add: jest.fn().mockResolvedValue(undefined) },
      },
      {
        provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
        useValue: { add: jest.fn().mockResolvedValue(undefined) },
      },
      {
        provide: PaymentsService,
        useValue: {
          initiatePayment: jest.fn().mockResolvedValue({ paymentUrl: 'https://pay.example.com/link' }),
        },
      },
      {
        provide: OrderNumberService,
        useValue: { generateOrderNumber: jest.fn().mockResolvedValue('ORD-0001') },
      },
      {
        provide: ConfigService,
        useValue: { get: jest.fn().mockReturnValue('https://app.example.com') },
      },
    ],
  }).compile();

  return module.get<QuotesService>(QuotesService);
}

// ─── Generators ──────────────────────────────────────────────────────────────

/** Generate a list of N sequential version calls (N between 1 and 20). */
const sequentialCallCountArb = fc.integer({ min: 1, max: 20 });

/** A minimal CreateQuoteDto shape adequate for testing. */
function makeCreateQuoteDto(customRequestId: string) {
  return {
    customRequestId,
    storeId: oidStr(),
    countryId: oidStr(),
    lines: [
      { description: 'Item A', qty: 1, unitPrice: 5000, currency: 'NGN' },
    ],
    deliveryFee: 0,
    currency: 'NGN',
    validUntil: new Date(Date.now() + 86_400_000).toISOString(),
  };
}

// ─── Property 2: Quote Version Is Monotonically Increasing ───────────────────

describe(
  'Property 2: Quote Version Is Monotonically Increasing — Validates: Requirements 4.1',
  () => {
    it(
      'property: calling createQuote N times for the same customRequestId produces ' +
        'strictly increasing versions starting at 1 with no gaps',
      async () => {
        await fc.assert(
          fc.asyncProperty(sequentialCallCountArb, async (n) => {
            const customRequestId = oidStr();
            const dto = makeCreateQuoteDto(customRequestId);
            const createdById = oidStr();

            // Track all versions that have been assigned so far.
            // The mock simulates the real DB behaviour: findOne returns the
            // highest version document that has been created so far.
            const versions: number[] = [];

            // findOne mock: each call returns the last inserted quote doc
            // (highest version), simulating { sort: { version: -1 } }.
            const findOneMock = jest.fn().mockImplementation(() => ({
              exec: jest.fn().mockResolvedValue(
                versions.length === 0
                  ? null
                  : makeQuoteDoc({ version: versions[versions.length - 1] }),
              ),
            }));

            // create mock: captures the version the service computed and
            // stores it, then returns the new document.
            const createMock = jest.fn().mockImplementation(
              (doc: { version: number }) => {
                versions.push(doc.version);
                return Promise.resolve(makeQuoteDoc({ version: doc.version, customRequestId: new Types.ObjectId(customRequestId) }));
              },
            );

            const quoteModelOverrides = {
              findOne: findOneMock,
              create: createMock,
            };

            const svc = await buildService({ quoteModelOverrides });

            // Fire N sequential createQuote calls
            for (let i = 0; i < n; i++) {
              await svc.createQuote(dto as never, createdById);
            }

            // Invariant checks:
            // 1. Exactly N versions were assigned.
            if (versions.length !== n) return false;

            // 2. First version must be 1 (positive integer).
            if (versions[0] !== 1) return false;

            // 3. Each subsequent version is exactly prev + 1 (no gaps, strictly increasing).
            for (let i = 1; i < versions.length; i++) {
              if (versions[i] !== versions[i - 1] + 1) return false;
            }

            return true;
          }),
          { numRuns: 100 },
        );
      },
    );

    it(
      'property: first quote for a customRequestId always gets version 1',
      async () => {
        await fc.assert(
          fc.asyncProperty(fc.constant(null), async () => {
            const customRequestId = oidStr();
            const dto = makeCreateQuoteDto(customRequestId);
            let assignedVersion: number | undefined;

            const svc = await buildService({
              quoteModelOverrides: {
                // No existing quotes — findOne returns null
                findOne: jest.fn().mockReturnValue({
                  exec: jest.fn().mockResolvedValue(null),
                }),
                create: jest.fn().mockImplementation((doc: { version: number }) => {
                  assignedVersion = doc.version;
                  return Promise.resolve(makeQuoteDoc({ version: doc.version }));
                }),
              },
            });

            await svc.createQuote(dto as never, oidStr());

            return assignedVersion === 1;
          }),
          { numRuns: 100 },
        );
      },
    );

    it(
      'property: version is always a positive integer',
      async () => {
        await fc.assert(
          fc.asyncProperty(
            fc.integer({ min: 0, max: 50 }),
            async (existingMaxVersion) => {
              const customRequestId = oidStr();
              const dto = makeCreateQuoteDto(customRequestId);
              let assignedVersion: number | undefined;

              const existingDoc =
                existingMaxVersion === 0
                  ? null
                  : makeQuoteDoc({ version: existingMaxVersion });

              const svc = await buildService({
                quoteModelOverrides: {
                  findOne: jest.fn().mockReturnValue({
                    exec: jest.fn().mockResolvedValue(existingDoc),
                  }),
                  create: jest.fn().mockImplementation((doc: { version: number }) => {
                    assignedVersion = doc.version;
                    return Promise.resolve(makeQuoteDoc({ version: doc.version }));
                  }),
                },
              });

              await svc.createQuote(dto as never, oidStr());

              // Must be a positive integer (> 0) and exactly existingMaxVersion + 1
              return (
                typeof assignedVersion === 'number' &&
                Number.isInteger(assignedVersion) &&
                assignedVersion > 0 &&
                assignedVersion === existingMaxVersion + 1
              );
            },
          ),
          { numRuns: 100 },
        );
      },
    );
  },
);

// ─── Property 3: At Most One Sent Quote Per CustomRequest ─────────────────────

describe(
  'Property 3: At Most One Sent Quote Per CustomRequest — Validates: Requirements 4.3',
  () => {
    it(
      'property: sendQuote always calls updateMany to supersede any existing sent quote ' +
        'before promoting the target quote — ensuring at most one sent quote',
      async () => {
        await fc.assert(
          fc.asyncProperty(
            // Generate 1–10 sequential send operations
            fc.integer({ min: 1, max: 10 }),
            async (sendCount) => {
              // Simulate a list of sent-quote statuses (the in-memory store).
              // Key: quoteId string → status string.
              const quoteStatuses = new Map<string, string>();
              const updateManyCalls: Array<{
                customRequestId: string;
                filter: { status: string };
                update: { $set: { status: string } };
              }> = [];

              const customRequestObjectId = oid();
              const customRequestIdStr = customRequestObjectId.toHexString();

              // Build N quote stubs, each initially 'draft'.
              const quoteIds: string[] = [];
              for (let i = 0; i < sendCount; i++) {
                const qId = oidStr();
                quoteIds.push(qId);
                quoteStatuses.set(qId, 'draft');
              }

              let updateManyCallCount = 0;

              const quoteModelMock = {
                db: {
                  startSession: jest.fn().mockResolvedValue({
                    withTransaction: jest.fn().mockImplementation(
                      (fn: () => Promise<unknown>) => fn(),
                    ),
                    endSession: jest.fn().mockResolvedValue(undefined),
                  }),
                },
                // findById returns the quote with its current status
                findById: jest.fn().mockImplementation((_id: Types.ObjectId) => {
                  const idStr = _id.toHexString();
                  const status = quoteStatuses.get(idStr) ?? 'draft';
                  return {
                    session: jest.fn().mockReturnThis(),
                    exec: jest.fn().mockResolvedValue(
                      makeQuoteDoc({
                        _id: new Types.ObjectId(idStr),
                        customRequestId: customRequestObjectId,
                        status,
                      }),
                    ),
                  };
                }),
                // updateMany: supersede all currently-sent quotes
                updateMany: jest.fn().mockImplementation(
                  (
                    filter: { customRequestId: Types.ObjectId; status: string },
                    update: { $set: { status: string } },
                    _opts: unknown,
                  ) => {
                    updateManyCalls.push({
                      customRequestId: filter.customRequestId.toHexString(),
                      filter: { status: filter.status },
                      update: { $set: { status: update.$set.status } },
                    });
                    updateManyCallCount++;
                    // Apply the supersede to all matching quote statuses
                    for (const [qId, st] of quoteStatuses.entries()) {
                      if (
                        qId !== 'target' && // placeholder, real check below
                        filter.customRequestId.equals(customRequestObjectId) &&
                        st === filter.status
                      ) {
                        quoteStatuses.set(qId, update.$set.status);
                      }
                    }
                    return { exec: jest.fn().mockResolvedValue({ modifiedCount: 1 }) };
                  },
                ),
                // findByIdAndUpdate: set the target quote to 'sent'
                findByIdAndUpdate: jest.fn().mockImplementation(
                  (_id: Types.ObjectId, updateDoc: { $set: { status: string } }) => {
                    const idStr = _id.toHexString();
                    quoteStatuses.set(idStr, updateDoc.$set.status);
                    return {
                      session: jest.fn().mockReturnThis(),
                      exec: jest.fn().mockResolvedValue(
                        makeQuoteDoc({
                          _id: new Types.ObjectId(idStr),
                          customRequestId: customRequestObjectId,
                          status: updateDoc.$set.status,
                          validUntil: new Date(Date.now() + 86_400_000),
                        }),
                      ),
                    };
                  },
                ),
              };

              const customRequestMock = {
                findById: jest.fn().mockReturnValue({
                  exec: jest.fn().mockResolvedValue(makeCustomRequestDoc()),
                }),
                findByIdAndUpdate: jest.fn().mockReturnValue({
                  session: jest.fn().mockReturnThis(),
                  exec: jest.fn().mockResolvedValue({
                    ...makeCustomRequestDoc(),
                    status: 'quote_sent',
                    _id: customRequestObjectId,
                  }),
                }),
              };

              const module: TestingModule = await Test.createTestingModule({
                providers: [
                  QuotesService,
                  {
                    provide: getModelToken(Quote.name),
                    useValue: quoteModelMock,
                  },
                  {
                    provide: getModelToken(CustomRequest.name),
                    useValue: customRequestMock,
                  },
                  {
                    provide: getModelToken(Order.name),
                    useValue: { create: jest.fn() },
                  },
                  {
                    provide: getModelToken(Store.name),
                    useValue: {
                      findById: jest.fn().mockReturnValue({
                        session: jest.fn().mockReturnThis(),
                        exec: jest.fn().mockResolvedValue({ code: 'TST' }),
                      }),
                    },
                  },
                  {
                    provide: getModelToken(User.name),
                    useValue: {
                      findById: jest.fn().mockReturnValue({
                        exec: jest.fn().mockResolvedValue(null),
                      }),
                    },
                  },
                  {
                    provide: getQueueToken(QUEUE_NAMES.QUOTES),
                    useValue: { add: jest.fn().mockResolvedValue(undefined) },
                  },
                  {
                    provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
                    useValue: { add: jest.fn().mockResolvedValue(undefined) },
                  },
                  {
                    provide: PaymentsService,
                    useValue: {
                      initiatePayment: jest.fn().mockResolvedValue({ paymentUrl: 'https://pay.example.com' }),
                    },
                  },
                  {
                    provide: OrderNumberService,
                    useValue: { generateOrderNumber: jest.fn().mockResolvedValue('ORD-0001') },
                  },
                  {
                    provide: ConfigService,
                    useValue: { get: jest.fn().mockReturnValue('https://app.example.com') },
                  },
                ],
              }).compile();

              const svc = module.get<QuotesService>(QuotesService);

              // Send each quote in sequence
              for (const qId of quoteIds) {
                // Before sending, the quote status must be 'draft' (not already sent)
                // Reset to draft if the previous loop iteration changed it
                quoteStatuses.set(qId, 'draft');
                await svc.sendQuote(qId);
              }

              // Invariant: updateMany was called exactly sendCount times
              // (once per sendQuote call to supersede previous sent quotes).
              if (updateManyCallCount !== sendCount) return false;

              // Invariant: every updateMany call targeted status='sent' quotes
              // and set them to 'superseded'.
              for (const call of updateManyCalls) {
                if (call.filter.status !== 'sent') return false;
                if (call.update.$set.status !== 'superseded') return false;
              }

              // Invariant: after all sends, at most one quote is in 'sent' status.
              const sentCount = [...quoteStatuses.values()].filter(
                (s) => s === 'sent',
              ).length;

              return sentCount <= 1;
            },
          ),
          { numRuns: 100 },
        );
      },
    );

    it(
      'property: supersede step always targets filter { status: "sent" } — ' +
        'it never accidentally supersedes draft, accepted, or other statuses',
      async () => {
        await fc.assert(
          fc.asyncProperty(
            // The existing quote has one of these non-sent statuses
            fc.constantFrom('draft', 'accepted', 'rejected', 'expired', 'superseded'),
            async (existingStatus) => {
              const customRequestObjectId = oid();
              const quoteId = oidStr();

              let updateManyFilterStatus: string | undefined;

              const quoteModelMock = {
                db: {
                  startSession: jest.fn().mockResolvedValue({
                    withTransaction: jest.fn().mockImplementation(
                      (fn: () => Promise<unknown>) => fn(),
                    ),
                    endSession: jest.fn().mockResolvedValue(undefined),
                  }),
                },
                findById: jest.fn().mockReturnValue({
                  session: jest.fn().mockReturnThis(),
                  exec: jest.fn().mockResolvedValue(
                    makeQuoteDoc({
                      _id: new Types.ObjectId(quoteId),
                      customRequestId: customRequestObjectId,
                      status: 'draft', // the quote being sent starts as draft
                    }),
                  ),
                }),
                updateMany: jest.fn().mockImplementation(
                  (filter: { status: string }) => {
                    updateManyFilterStatus = filter.status;
                    return { exec: jest.fn().mockResolvedValue({ modifiedCount: 0 }) };
                  },
                ),
                findByIdAndUpdate: jest.fn().mockReturnValue({
                  session: jest.fn().mockReturnThis(),
                  exec: jest.fn().mockResolvedValue(
                    makeQuoteDoc({
                      _id: new Types.ObjectId(quoteId),
                      status: 'sent',
                      validUntil: new Date(Date.now() + 86_400_000),
                    }),
                  ),
                }),
              };

              const customRequestMock = {
                findById: jest.fn().mockReturnValue({
                  exec: jest.fn().mockResolvedValue(makeCustomRequestDoc()),
                }),
                findByIdAndUpdate: jest.fn().mockReturnValue({
                  session: jest.fn().mockReturnThis(),
                  exec: jest.fn().mockResolvedValue({
                    ...makeCustomRequestDoc(),
                    _id: customRequestObjectId,
                    status: 'quote_sent',
                  }),
                }),
              };

              const module: TestingModule = await Test.createTestingModule({
                providers: [
                  QuotesService,
                  {
                    provide: getModelToken(Quote.name),
                    useValue: quoteModelMock,
                  },
                  {
                    provide: getModelToken(CustomRequest.name),
                    useValue: customRequestMock,
                  },
                  { provide: getModelToken(Order.name), useValue: {} },
                  { provide: getModelToken(Store.name), useValue: {} },
                  { provide: getModelToken(User.name), useValue: {} },
                  {
                    provide: getQueueToken(QUEUE_NAMES.QUOTES),
                    useValue: { add: jest.fn().mockResolvedValue(undefined) },
                  },
                  {
                    provide: getQueueToken(QUEUE_NAMES.NOTIFICATIONS),
                    useValue: { add: jest.fn().mockResolvedValue(undefined) },
                  },
                  {
                    provide: PaymentsService,
                    useValue: { initiatePayment: jest.fn() },
                  },
                  {
                    provide: OrderNumberService,
                    useValue: { generateOrderNumber: jest.fn() },
                  },
                  {
                    provide: ConfigService,
                    useValue: { get: jest.fn().mockReturnValue('') },
                  },
                ],
              }).compile();

              const svc = module.get<QuotesService>(QuotesService);
              await svc.sendQuote(quoteId);

              // The filter used by updateMany must always be { status: 'sent' }
              return updateManyFilterStatus === 'sent';
            },
          ),
          { numRuns: 100 },
        );
      },
    );
  },
);
