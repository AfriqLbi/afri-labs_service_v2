import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import {
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { CustomRequestsService } from './custom-requests.service';
import { CustomRequest } from './schemas/custom-request.schema';
import { Country } from '../organisation/schemas/country.schema';
import { AuditService } from '../../core/audit/audit.service';
import { ErrorCode } from '../../shared/types/error-codes';
import { ScopeContext } from '../../shared/types/scope-context.types';
import { CreateCustomRequestDto } from './dto/create-custom-request.dto';
import { UpdateCustomRequestDto } from './dto/update-custom-request.dto';

// ─── Helper factories ─────────────────────────────────────────────────────────

function oid() {
  return new Types.ObjectId().toHexString();
}

const storeId = oid();
const countryId = oid();
const customerId = oid();
const staffId = oid();

function makeCountry(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(countryId),
    featureFlags: {
      customRequestsEnabled: true,
      posEnabled: true,
      giftsEnabled: true,
      returnsEnabled: true,
      guestCheckoutEnabled: true,
    },
    ...overrides,
  };
}

function makeCustomRequestDoc(overrides: Record<string, unknown> = {}) {
  const id = oid();
  return {
    _id: new Types.ObjectId(id),
    storeId: new Types.ObjectId(storeId),
    countryId: new Types.ObjectId(countryId),
    customerId: new Types.ObjectId(customerId),
    guestEmail: null,
    title: 'Test Suit',
    description: 'A bespoke 3-piece suit',
    measurements: new Map<string, number>([['chest_cm', 92]]),
    referenceImageUrls: [],
    budget: null,
    currency: 'NGN',
    status: 'submitted',
    assignedStaffId: null,
    priceLocked: false,
    measurementsLocked: false,
    notes: null,
    ...overrides,
  };
}

function makeCreateDto(
  overrides: Partial<CreateCustomRequestDto> = {},
): CreateCustomRequestDto {
  return {
    storeId,
    countryId,
    customerId,
    title: 'Test Suit',
    description: 'A bespoke 3-piece suit',
    currency: 'NGN',
    ...overrides,
  };
}

function staffCtx(
  storeIds: string[] = [storeId],
  roles: ScopeContext['roles'] = ['store_staff'],
): ScopeContext {
  return {
    userId: oid(),
    companyId: oid(),
    countryIds: [countryId],
    storeIds,
    roles,
  };
}

function managerCtx(storeIds: string[] = [storeId]): ScopeContext {
  return {
    userId: oid(),
    companyId: oid(),
    countryIds: [countryId],
    storeIds,
    roles: ['store_manager'],
  };
}

function superAdminCtx(): ScopeContext {
  return {
    userId: oid(),
    companyId: oid(),
    countryIds: [],
    storeIds: [],
    roles: ['super_admin'],
  };
}

function customerCtx(uid: string = customerId): ScopeContext {
  return {
    userId: uid,
    companyId: oid(),
    countryIds: [countryId],
    storeIds: [storeId],
    roles: ['customer'],
  };
}

// ─── Mock factories ───────────────────────────────────────────────────────────

function makeCountryModel(result: unknown) {
  return {
    findById: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(result),
    }),
  };
}

function makeCustomRequestModel(opts: {
  createResult?: unknown;
  findByIdResult?: unknown;
  findResult?: unknown;
  findOneAndUpdateResult?: unknown;
} = {}) {
  return {
    create: jest.fn().mockResolvedValue(opts.createResult ?? null),
    findById: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(opts.findByIdResult ?? null),
    }),
    find: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(opts.findResult ?? []),
    }),
    findByIdAndUpdate: jest.fn().mockReturnValue({
      exec: jest
        .fn()
        .mockResolvedValue(opts.findOneAndUpdateResult ?? opts.findByIdResult ?? null),
    }),
  };
}

function makeAuditService() {
  return { enqueue: jest.fn() };
}

async function buildService(
  customRequestModelOptions: Parameters<typeof makeCustomRequestModel>[0] = {},
  countryResult: unknown = makeCountry(),
) {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      CustomRequestsService,
      {
        provide: getModelToken(CustomRequest.name),
        useValue: makeCustomRequestModel(customRequestModelOptions),
      },
      {
        provide: getModelToken(Country.name),
        useValue: makeCountryModel(countryResult),
      },
      {
        provide: AuditService,
        useValue: makeAuditService(),
      },
    ],
  }).compile();

  return module.get<CustomRequestsService>(CustomRequestsService);
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('CustomRequestsService', () => {
  // ── submitRequest ──────────────────────────────────────────────────────────

  describe('submitRequest', () => {
    it('creates a document with status=submitted when flag is enabled', async () => {
      const doc = makeCustomRequestDoc();
      const svc = await buildService({ createResult: doc });

      const result = await svc.submitRequest(makeCreateDto());

      expect(result).toBe(doc);
    });

    it('throws FEATURE_DISABLED when customRequestsEnabled is false', async () => {
      const country = makeCountry({
        featureFlags: { customRequestsEnabled: false },
      });
      const svc = await buildService({}, country);

      await expect(svc.submitRequest(makeCreateDto())).rejects.toThrow(
        UnprocessableEntityException,
      );

      await expect(svc.submitRequest(makeCreateDto())).rejects.toMatchObject({
        response: { code: ErrorCode.FEATURE_DISABLED },
      });
    });

    it('throws NOT_FOUND when country does not exist', async () => {
      const svc = await buildService({}, null);

      await expect(svc.submitRequest(makeCreateDto())).rejects.toThrow(
        NotFoundException,
      );
    });

    it('enqueues an audit job with action custom_request_submitted', async () => {
      const doc = makeCustomRequestDoc();
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          CustomRequestsService,
          {
            provide: getModelToken(CustomRequest.name),
            useValue: makeCustomRequestModel({ createResult: doc }),
          },
          {
            provide: getModelToken(Country.name),
            useValue: makeCountryModel(makeCountry()),
          },
          {
            provide: AuditService,
            useValue: makeAuditService(),
          },
        ],
      }).compile();

      const svc = module.get<CustomRequestsService>(CustomRequestsService);
      const audit = module.get<AuditService>(AuditService);

      await svc.submitRequest(makeCreateDto());

      expect(audit.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'custom_request_submitted' }),
      );
    });

    it('sets status=submitted regardless of any dto field', async () => {
      let capturedCreate: Record<string, unknown> = {};
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          CustomRequestsService,
          {
            provide: getModelToken(CustomRequest.name),
            useValue: {
              create: jest.fn().mockImplementation((data) => {
                capturedCreate = data as Record<string, unknown>;
                return Promise.resolve({ ...data, _id: new Types.ObjectId() });
              }),
              findById: jest.fn(),
              find: jest.fn(),
              findByIdAndUpdate: jest.fn(),
            },
          },
          {
            provide: getModelToken(Country.name),
            useValue: makeCountryModel(makeCountry()),
          },
          {
            provide: AuditService,
            useValue: makeAuditService(),
          },
        ],
      }).compile();

      const svc = module.get<CustomRequestsService>(CustomRequestsService);
      await svc.submitRequest(makeCreateDto());

      expect(capturedCreate['status']).toBe('submitted');
    });
  });

  // ── findById ───────────────────────────────────────────────────────────────

  describe('findById', () => {
    it('returns the document when found', async () => {
      const doc = makeCustomRequestDoc();
      const svc = await buildService({ findByIdResult: doc });

      const result = await svc.findById(oid());

      expect(result).toBe(doc);
    });

    it('throws NOT_FOUND when document does not exist', async () => {
      const svc = await buildService({ findByIdResult: null });

      await expect(svc.findById(oid())).rejects.toThrow(NotFoundException);
    });
  });

  // ── findAll ────────────────────────────────────────────────────────────────

  describe('findAll', () => {
    it('returns all results for super_admin without scope restriction', async () => {
      const docs = [makeCustomRequestDoc()];
      const svc = await buildService({ findResult: docs });

      const result = await svc.findAll(superAdminCtx());

      expect(result).toBe(docs);
    });

    it('returns requests matching storeIds for staff', async () => {
      const docs = [makeCustomRequestDoc()];
      const svc = await buildService({ findResult: docs });

      const result = await svc.findAll(staffCtx([storeId]));

      expect(result).toBe(docs);
    });

    it('returns empty array when staff has no store in scope', async () => {
      const svc = await buildService({ findResult: [] });

      const result = await svc.findAll(staffCtx([storeId]), oid());

      expect(result).toHaveLength(0);
    });
  });

  // ── updateRequest ──────────────────────────────────────────────────────────

  describe('updateRequest', () => {
    it('updates allowed fields when not locked', async () => {
      const doc = makeCustomRequestDoc({ priceLocked: false, measurementsLocked: false });
      const updated = { ...doc, title: 'New Title' };
      const svc = await buildService({
        findByIdResult: doc,
        findOneAndUpdateResult: updated,
      });

      const result = await svc.updateRequest(
        oid(),
        { title: 'New Title' } as UpdateCustomRequestDto,
        managerCtx(),
      );

      expect(result).toBe(updated);
    });

    it('throws PRICE_LOCKED when lines are present and priceLocked=true', async () => {
      const doc = makeCustomRequestDoc({ priceLocked: true });
      const svc = await buildService({ findByIdResult: doc });

      await expect(
        svc.updateRequest(
          oid(),
          { lines: [{ description: 'x', qty: 1, unitPrice: 500, currency: 'NGN' }] } as UpdateCustomRequestDto,
          managerCtx(),
        ),
      ).rejects.toThrow(UnprocessableEntityException);

      await expect(
        svc.updateRequest(
          oid(),
          { lines: [{ description: 'x', qty: 1, unitPrice: 500, currency: 'NGN' }] } as UpdateCustomRequestDto,
          managerCtx(),
        ),
      ).rejects.toMatchObject({
        response: { code: ErrorCode.PRICE_LOCKED },
      });
    });

    it('throws PRICE_LOCKED when measurements are present and measurementsLocked=true', async () => {
      const doc = makeCustomRequestDoc({ measurementsLocked: true });
      const svc = await buildService({ findByIdResult: doc });

      await expect(
        svc.updateRequest(
          oid(),
          { measurements: { chest_cm: 94 } } as UpdateCustomRequestDto,
          managerCtx(),
        ),
      ).rejects.toThrow(UnprocessableEntityException);

      await expect(
        svc.updateRequest(
          oid(),
          { measurements: { chest_cm: 94 } } as UpdateCustomRequestDto,
          managerCtx(),
        ),
      ).rejects.toMatchObject({
        response: { code: ErrorCode.PRICE_LOCKED },
      });
    });

    it('allows title/notes update even when priceLocked=true', async () => {
      const doc = makeCustomRequestDoc({ priceLocked: true });
      const updated = { ...doc, notes: 'Updated note' };
      const svc = await buildService({
        findByIdResult: doc,
        findOneAndUpdateResult: updated,
      });

      const result = await svc.updateRequest(
        oid(),
        { notes: 'Updated note' } as UpdateCustomRequestDto,
        managerCtx(),
      );

      expect(result).toBe(updated);
    });

    it('throws SCOPE_VIOLATION when staff accesses request outside their store scope', async () => {
      const doc = makeCustomRequestDoc({
        storeId: new Types.ObjectId(oid()), // different store
      });
      const svc = await buildService({ findByIdResult: doc });

      await expect(
        svc.updateRequest(oid(), {}, staffCtx([storeId])),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws SCOPE_VIOLATION when customer tries to update another customer request', async () => {
      const otherCustomerId = oid();
      const doc = makeCustomRequestDoc({
        customerId: new Types.ObjectId(otherCustomerId),
      });
      const svc = await buildService({ findByIdResult: doc });

      await expect(
        svc.updateRequest(oid(), {}, customerCtx(oid())),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  // ── assignStaff ────────────────────────────────────────────────────────────

  describe('assignStaff', () => {
    it('transitions from submitted to under_review and sets assignedStaffId', async () => {
      const doc = makeCustomRequestDoc({ status: 'submitted' });
      const updated = {
        ...doc,
        status: 'under_review',
        assignedStaffId: new Types.ObjectId(staffId),
      };
      const svc = await buildService({
        findByIdResult: doc,
        findOneAndUpdateResult: updated,
      });

      const result = await svc.assignStaff(oid(), staffId, managerCtx());

      expect(result).toBe(updated);
    });

    it('throws FORBIDDEN when caller is store_staff (not store_manager+)', async () => {
      const doc = makeCustomRequestDoc();
      const svc = await buildService({ findByIdResult: doc });

      await expect(
        svc.assignStaff(oid(), staffId, staffCtx([storeId], ['store_staff'])),
      ).rejects.toThrow(ForbiddenException);
    });

    it('allows super_admin to assign staff', async () => {
      const doc = makeCustomRequestDoc({ status: 'submitted' });
      const updated = { ...doc, status: 'under_review' };
      const svc = await buildService({
        findByIdResult: doc,
        findOneAndUpdateResult: updated,
      });

      const result = await svc.assignStaff(oid(), staffId, superAdminCtx());

      expect(result).toBe(updated);
    });

    it('transitions from quote_sent back to under_review when re-assigning', async () => {
      const doc = makeCustomRequestDoc({ status: 'quote_sent' });
      const updated = { ...doc, status: 'under_review' };
      const svc = await buildService({
        findByIdResult: doc,
        findOneAndUpdateResult: updated,
      });

      const result = await svc.assignStaff(oid(), staffId, managerCtx());

      expect(result).toBe(updated);
    });

    it('does not change status when already under_review', async () => {
      const doc = makeCustomRequestDoc({ status: 'under_review' });
      const updated = { ...doc }; // status unchanged
      const svc = await buildService({
        findByIdResult: doc,
        findOneAndUpdateResult: updated,
      });

      const result = await svc.assignStaff(oid(), staffId, managerCtx());

      // Status should remain under_review (no $set override)
      expect(result.status).toBe('under_review');
    });
  });

  // ── lock ───────────────────────────────────────────────────────────────────

  describe('lock', () => {
    it('calls findByIdAndUpdate with priceLocked and measurementsLocked=true', async () => {
      const model = makeCustomRequestModel({
        findOneAndUpdateResult: makeCustomRequestDoc({
          priceLocked: true,
          measurementsLocked: true,
        }),
      });

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          CustomRequestsService,
          {
            provide: getModelToken(CustomRequest.name),
            useValue: model,
          },
          {
            provide: getModelToken(Country.name),
            useValue: makeCountryModel(makeCountry()),
          },
          {
            provide: AuditService,
            useValue: makeAuditService(),
          },
        ],
      }).compile();

      const svc = module.get<CustomRequestsService>(CustomRequestsService);
      await svc.lock(oid());

      expect(model.findByIdAndUpdate).toHaveBeenCalledWith(
        expect.any(Types.ObjectId),
        { $set: { priceLocked: true, measurementsLocked: true } },
      );
    });
  });

  // ── cancelRequest ──────────────────────────────────────────────────────────

  describe('cancelRequest', () => {
    it('cancels a submitted request (manager)', async () => {
      const doc = makeCustomRequestDoc({ status: 'submitted' });
      const updated = { ...doc, status: 'cancelled' };
      const svc = await buildService({
        findByIdResult: doc,
        findOneAndUpdateResult: updated,
      });

      const result = await svc.cancelRequest(oid(), managerCtx());

      expect(result.status).toBe('cancelled');
    });

    it('throws ORDER_TRANSITION_INVALID when status is in_production', async () => {
      const doc = makeCustomRequestDoc({ status: 'in_production' });
      const svc = await buildService({ findByIdResult: doc });

      await expect(svc.cancelRequest(oid(), managerCtx())).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('throws FORBIDDEN when caller is store_staff', async () => {
      const doc = makeCustomRequestDoc({ status: 'submitted' });
      const svc = await buildService({ findByIdResult: doc });

      await expect(
        svc.cancelRequest(oid(), staffCtx([storeId], ['store_staff'])),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws ORDER_TRANSITION_INVALID when already cancelled', async () => {
      const doc = makeCustomRequestDoc({ status: 'cancelled' });
      const svc = await buildService({ findByIdResult: doc });

      await expect(svc.cancelRequest(oid(), managerCtx())).rejects.toThrow(
        UnprocessableEntityException,
      );
    });
  });
});
