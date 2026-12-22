/**
 * Property Tests — SupportService (Task 16.4).
 *
 * Property 12: Closed Tickets Are Terminal
 *   For any SupportTicket with status = 'closed', any subsequent PATCH
 *   targeting the status field returns HTTP 422 TICKET_ALREADY_CLOSED,
 *   regardless of the requested new status value.
 *
 * Validates: Requirement 11.5
 */

import 'reflect-metadata';
import fc from 'fast-check';
import {
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { SupportService } from './support.service';
import { ScopeContext } from '../../shared/types/scope-context.types';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function oid(): Types.ObjectId {
  return new Types.ObjectId();
}

function oidStr(): string {
  return new Types.ObjectId().toHexString();
}

const storeId = oidStr();

const staffCtx: ScopeContext = {
  userId: oidStr(),
  companyId: oidStr(),
  countryIds: [],
  storeIds: [storeId],
  roles: ['store_staff'],
};

const customerCtx: ScopeContext = {
  userId: oidStr(),
  companyId: oidStr(),
  countryIds: [],
  storeIds: [storeId],
  roles: ['customer'],
};

const ticketStatusArb = fc.constantFrom(
  'open',
  'in_progress',
  'resolved',
  'closed',
) as fc.Arbitrary<'open' | 'in_progress' | 'resolved' | 'closed'>;

function makeHarness(ticketStatus: string, overrides: Record<string, unknown> = {}) {
  const ticket = {
    _id: oid(),
    storeId: new Types.ObjectId(storeId),
    countryId: oid(),
    customerId: null,
    orderId: null,
    subject: 'Subject',
    description: 'Description',
    channel: 'web',
    status: ticketStatus,
    assignedStaffId: null,
    resolvedAt: null,
    closedAt: null,
    ...overrides,
  };

  const findByIdAndUpdate = jest
    .fn()
    .mockReturnValue({ exec: jest.fn().mockResolvedValue({ ...ticket }) });

  const ticketModel = {
    create: jest.fn().mockResolvedValue(ticket),
    findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(ticket) }),
    findByIdAndUpdate,
    find: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
  };

  const auditEnqueue = jest.fn();

  const service = new SupportService(
    ticketModel as never,
    { enqueue: auditEnqueue } as never,
  );

  return { service, ticket, ticketModel, auditEnqueue, findByIdAndUpdate };
}

// ─── Property 12: closed tickets are terminal ────────────────────────────────

describe(
  'Property 12: Closed Tickets Are Terminal — Validates: Requirement 11.5',
  () => {
    it(
      'property: any status mutation on a closed ticket is rejected with TICKET_ALREADY_CLOSED regardless of the requested target',
      async () => {
        await fc.assert(
          fc.asyncProperty(ticketStatusArb, async (requestedStatus) => {
            const { service, ticket, findByIdAndUpdate } = makeHarness('closed');

            let threwClosedCode = false;
            try {
              await service.updateStatus(String(ticket._id), requestedStatus, staffCtx);
            } catch (err) {
              threwClosedCode =
                err instanceof UnprocessableEntityException &&
                (err.getResponse() as { code?: string }).code === 'TICKET_ALREADY_CLOSED';
            }

            return threwClosedCode && findByIdAndUpdate.mock.calls.length === 0;
          }),
          { numRuns: 100 },
        );
      },
    );
  },
);

// ─── Example-based lifecycle checks ────────────────────────────────────────

describe('SupportService lifecycle', () => {
  it('creates tickets with status open and enqueues the support_ticket_created audit job', async () => {
    const { service, auditEnqueue } = makeHarness('open');

    await service.createTicket(
      {
        storeId,
        countryId: oidStr(),
        subject: 'Where is my order?',
        description: 'Please help',
        channel: 'web',
      } as never,
      null,
    );

    expect(auditEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'support_ticket_created' }),
    );
  });

  it('assigns a staff member and transitions an open ticket to in_progress', async () => {
    const { service, ticket, findByIdAndUpdate } = makeHarness('open');

    await service.assignTicket(String(ticket._id), oidStr(), staffCtx);

    const update = findByIdAndUpdate.mock.calls[0][1] as {
      $set: Record<string, unknown>;
    };
    expect(update.$set.status).toBe('in_progress');
  });

  it('stamps resolvedAt when transitioning to resolved', async () => {
    const { service, ticket, findByIdAndUpdate } = makeHarness('in_progress');

    await service.updateStatus(String(ticket._id), 'resolved', staffCtx);

    const update = findByIdAndUpdate.mock.calls[0][1] as {
      $set: Record<string, unknown>;
    };
    expect(update.$set.status).toBe('resolved');
    expect(update.$set.resolvedAt).toBeInstanceOf(Date);
  });

  it('stamps closedAt when transitioning to closed', async () => {
    const { service, ticket, findByIdAndUpdate } = makeHarness('resolved');

    await service.updateStatus(String(ticket._id), 'closed', staffCtx);

    const update = findByIdAndUpdate.mock.calls[0][1] as {
      $set: Record<string, unknown>;
    };
    expect(update.$set.status).toBe('closed');
    expect(update.$set.closedAt).toBeInstanceOf(Date);
  });

  it('blocks customer access to a ticket they do not own', async () => {
    const { service, ticket } = makeHarness('open', {
      customerId: oid(),
    });

    await expect(
      service.findForCaller(String(ticket._id), customerCtx),
    ).rejects.toThrow(ForbiddenException);
  });
});
