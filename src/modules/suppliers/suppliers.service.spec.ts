import { Test } from "@nestjs/testing";
import { getModelToken } from "@nestjs/mongoose";
import {
  BadRequestException,
  MethodNotAllowedException,
} from "@nestjs/common";
import { Types } from "mongoose";
import { SuppliersService } from "./suppliers.service";
import { Supplier } from "./schemas/supplier.schema";
import { ScopeContext } from "../../shared/types/scope-context.types";

// Valid 24-char hex ids (safe for `new Types.ObjectId(...)`)
const COMPANY_ID = "aaaaaaaaaaaaaaaaaaaaaaaa";
const SUPPLIER_ID = "bbbbbbbbbbbbbbbbbbbbbbbb";

const superAdminCtx: ScopeContext = {
  userId: "admin",
  companyId: "global",
  countryIds: [],
  storeIds: [],
  roles: ["super_admin"],
};

const managerCtx: ScopeContext = {
  userId: "mgr",
  companyId: COMPANY_ID,
  countryIds: [],
  storeIds: [],
  roles: ["country_manager"],
};

function makeModel() {
  return {
    create: jest.fn().mockResolvedValue({ _id: SUPPLIER_ID }),
    findById: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    findByIdAndUpdate: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
    find: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
  };
}

async function buildService(model: ReturnType<typeof makeModel>) {
  const module = await Test.createTestingModule({
    providers: [
      SuppliersService,
      { provide: getModelToken(Supplier.name), useValue: model },
    ],
  }).compile();
  return module.get(SuppliersService);
}

describe("SuppliersService", () => {
  let service: SuppliersService;
  let supplierModel: ReturnType<typeof makeModel>;

  beforeEach(async () => {
    supplierModel = makeModel();
    service = await buildService(supplierModel);
  });

  // ─── Scope sentinels must never reach an ObjectId cast ────────────────

  it("findAll with companyId 'global' (super_admin) does not cast a scope sentinel", async () => {
    await expect(
      service.findAll({}, superAdminCtx),
    ).resolves.toEqual([]);

    expect(supplierModel.find).toHaveBeenCalledWith({});
  });

  it("findAll with empty countryIds/storeIds still resolves and scopes by company", async () => {
    await service.findAll({}, managerCtx);

    const filter = supplierModel.find.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(filter["companyId"]).toBeInstanceOf(Types.ObjectId);
    expect(String(filter["companyId"])).toBe(COMPANY_ID);
  });

  it("findAll with a non-super_admin 'global' companyId returns no suppliers instead of throwing", async () => {
    const scopelessCtx: ScopeContext = {
      ...managerCtx,
      companyId: "global",
    };

    await expect(service.findAll({}, scopelessCtx)).resolves.toEqual([]);

    const filter = supplierModel.find.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(filter["companyId"]).toEqual({ $in: [] });
  });

  it("findAll rejects an invalid client-supplied companyId with BadRequestException", async () => {
    await expect(
      service.findAll({ companyId: "global" }, superAdminCtx),
    ).rejects.toThrow(BadRequestException);
  });

  // ─── Invalid client-supplied ids are 400s, never internal errors ──────

  it("findOne rejects a non-hex id with BadRequestException without querying", async () => {
    await expect(service.findOne("not-a-hex-id", superAdminCtx)).rejects.toThrow(
      BadRequestException,
    );
    expect(supplierModel.findById).not.toHaveBeenCalled();
  });

  it("update rejects a non-hex id with BadRequestException without querying", async () => {
    await expect(
      service.update("", { name: "X" }, superAdminCtx),
    ).rejects.toThrow(BadRequestException);
    expect(supplierModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it("create rejects an invalid companyId with BadRequestException", async () => {
    await expect(
      service.create(
        {
          companyId: "global",
          name: "Vendor",
          countryCode: "NG",
          currency: "NGN",
        },
        superAdminCtx,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(supplierModel.create).not.toHaveBeenCalled();
  });

  it("delete always throws MethodNotAllowedException", () => {
    expect(() => service.delete(SUPPLIER_ID)).toThrow(
      MethodNotAllowedException,
    );
  });
});
