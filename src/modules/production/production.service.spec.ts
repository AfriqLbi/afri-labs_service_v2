/**
 * Unit Tests — ProductionService state machine (Task 8.5).
 *
 * Covers the ProductionJob lifecycle transitions enumerated in the tasks:
 *   - all stages done → job transitions to qc_pending
 *   - QC passed → job completed and the linked Order transitions to ready
 *   - QC failed → job returns to in_progress and reworkCount is incremented
 *   - cancellation is allowed only from created / in_progress
 *
 * Validates: Requirements 5.3, 5.4, 5.5, 5.6
 */

import { ForbiddenException, UnprocessableEntityException } from "@nestjs/common";
import { Types } from "mongoose";

import { ProductionService } from "./production.service";
import { ScopeContext } from "../../shared/types/scope-context.types";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function oid(): string {
  return new Types.ObjectId().toHexString();
}

const storeId = oid();
const orderId = oid();

function makeCtx(
  roles: ScopeContext["roles"] = ["store_manager"],
  overrides: Partial<ScopeContext> = {},
): ScopeContext {
  return {
    userId: oid(),
    companyId: oid(),
    countryIds: [],
    storeIds: [storeId],
    roles,
    ...overrides,
  };
}

function makeJobDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    storeId: new Types.ObjectId(storeId),
    countryId: new Types.ObjectId(),
    orderId: new Types.ObjectId(orderId),
    customRequestId: null,
    stages: [
      { name: "cutting", status: "done", startedAt: null, completedAt: new Date() },
      { name: "sewing", status: "done", startedAt: null, completedAt: new Date() },
    ],
    status: "in_progress",
    qcStatus: "pending",
    reworkCount: 0,
    ...overrides,
  };
}

function makeOrderDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(orderId),
    storeId: new Types.ObjectId(storeId),
    countryId: new Types.ObjectId(),
    status: "confirmed",
    version: 3,
    channel: "custom_request",
    customRequestId: null,
    ...overrides,
  };
}

interface Harness {
  service: ProductionService;
  jobFindById: jest.Mock;
  jobFindByIdAndUpdate: jest.Mock;
  jobCreate: jest.Mock;
  orderFindById: jest.Mock;
  orderFindByIdAndUpdate: jest.Mock;
  orderFindOneAndUpdate: jest.Mock;
  customRequestFindOneAndUpdate: jest.Mock;
  queueAdd: jest.Mock;
  auditEnqueue: jest.Mock;
}

function makeHarness(jobDoc: Record<string, unknown>, orderDoc: Record<string, unknown>): Harness {
  const jobFindById = jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(jobDoc) });
  const jobFindByIdAndUpdate = jest
    .fn()
    .mockReturnValue({ exec: jest.fn().mockResolvedValue(jobDoc) });
  const jobCreate = jest.fn().mockResolvedValue(jobDoc);
  const orderFindById = jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(orderDoc) });
  const orderFindByIdAndUpdate = jest
    .fn()
    .mockReturnValue({ exec: jest.fn().mockResolvedValue({ ...orderDoc, status: "in_production" }) });
  const orderFindOneAndUpdate = jest
    .fn()
    .mockReturnValue({ exec: jest.fn().mockResolvedValue({ ...orderDoc, status: "ready" }) });
  const customRequestFindOneAndUpdate = jest
    .fn()
    .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) });
  const queueAdd = jest.fn().mockResolvedValue(undefined);
  const auditEnqueue = jest.fn();

  const jobModel = {
    findById: jobFindById,
    findByIdAndUpdate: jobFindByIdAndUpdate,
    findOneAndUpdate: jest.fn(),
    create: jobCreate,
    find: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
  };
  const orderModel = {
    findById: orderFindById,
    findOneAndUpdate: orderFindOneAndUpdate,
  };
  const customRequestModel = {
    findOneAndUpdate: customRequestFindOneAndUpdate,
  };

  const service = new ProductionService(
    jobModel as never,
    orderModel as never,
    customRequestModel as never,
    { add: queueAdd } as never,
    { enqueue: auditEnqueue } as never,
  );

  return {
    service,
    jobFindById,
    jobFindByIdAndUpdate,
    jobCreate,
    orderFindById,
    orderFindByIdAndUpdate,
    orderFindOneAndUpdate,
    customRequestFindOneAndUpdate,
    queueAdd,
    auditEnqueue,
  };
}

// ─── Stages → qc_pending ─────────────────────────────────────────────────────

describe("ProductionService.updateStages", () => {
  it("transitions the job to qc_pending when all stages are done", async () => {
    const job = makeJobDoc({ status: "in_progress" });
    const harness = makeHarness(job, makeOrderDoc());

    const updated = await harness.service.updateStages(
      String(job._id),
      [],
      makeCtx(["tailor"]),
    );

    expect(updated).toBeDefined();
    const call = harness.jobFindByIdAndUpdate.mock.calls[0];
    const update = call[1] as { $set: Record<string, unknown> };
    expect(update.$set["status"]).toBe("qc_pending");
  });

  it("keeps the current status when at least one stage is not done", async () => {
    const job = makeJobDoc({
      status: "in_progress",
      stages: [
        { name: "cutting", status: "done", startedAt: null, completedAt: new Date() },
        { name: "sewing", status: "in_progress", startedAt: new Date(), completedAt: null },
      ],
    });
    const harness = makeHarness(job, makeOrderDoc());

    await harness.service.updateStages(String(job._id), [], makeCtx(["tailor"]));

    const update = harness.jobFindByIdAndUpdate.mock.calls[0][1] as {
      $set: Record<string, unknown>;
    };
    expect(update.$set["status"]).toBeUndefined();
  });

  it("rejects an update addressing a stage index that does not exist", async () => {
    const job = makeJobDoc({ status: "in_progress" });
    const harness = makeHarness(job, makeOrderDoc());

    await expect(
      harness.service.updateStages(
        String(job._id),
        [{ stageIndex: 9, status: "done" }],
        makeCtx(["tailor"]),
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });
});

// ─── QC outcomes ─────────────────────────────────────────────────────────────

describe("ProductionService.recordQc", () => {
  it("completes the job and transitions the Order to ready on a QC pass", async () => {
    const job = makeJobDoc({ status: "qc_pending" });
    const order = makeOrderDoc({ status: "in_production", version: 7 });
    const harness = makeHarness(job, order);

    await harness.service.recordQc(String(job._id), "passed", "all good", makeCtx(["store_manager"]));

    const jobUpdate = harness.jobFindByIdAndUpdate.mock.calls[0][1] as {
      $set: Record<string, unknown>;
    };
    expect(jobUpdate.$set["status"]).toBe("completed");
    expect(jobUpdate.$set["qcStatus"]).toBe("passed");

    const orderFilter = harness.orderFindOneAndUpdate.mock.calls[0][0] as Record<string, unknown>;
    const orderUpdate = harness.orderFindOneAndUpdate.mock.calls[0][1] as {
      $set: Record<string, unknown>;
    };
    expect(String(orderFilter._id)).toBe(String(order._id));
    expect(orderFilter["version"]).toBe(7);
    expect(orderUpdate.$set["status"]).toBe("ready");
  });

  it("returns the job to in_progress and increments reworkCount on a QC fail", async () => {
    const job = makeJobDoc({ status: "qc_pending", reworkCount: 1 });
    const harness = makeHarness(job, makeOrderDoc({ status: "in_production" }));

    await harness.service.recordQc(String(job._id), "failed", "seam issue", makeCtx(["store_manager"]));

    const jobUpdate = harness.jobFindByIdAndUpdate.mock.calls[0][1] as {
      $set: Record<string, unknown>;
      $inc?: Record<string, number>;
    };
    expect(jobUpdate.$set["status"]).toBe("in_progress");
    expect(jobUpdate.$set["qcStatus"]).toBe("failed");
    expect(jobUpdate.$inc).toEqual({ reworkCount: 1 });

    // A failed QC never touches the Order status.
    expect(harness.orderFindOneAndUpdate).not.toHaveBeenCalled();
  });

  it("rejects QC recording on a job that is not qc_pending", async () => {
    const job = makeJobDoc({ status: "created" });
    const harness = makeHarness(job, makeOrderDoc());

    await expect(
      harness.service.recordQc(String(job._id), "passed", null, makeCtx(["store_manager"])),
    ).rejects.toThrow(UnprocessableEntityException);
  });
});

// ─── Cancellation ────────────────────────────────────────────────────────────

describe("ProductionService.cancelJob", () => {
  it.each(["created", "in_progress"] as const)(
    "allows cancelling a job in status %s",
    async (status) => {
      const job = makeJobDoc({ status });
      const harness = makeHarness(job, makeOrderDoc());

      const updated = await harness.service.cancelJob(
        String(job._id),
        makeCtx(["store_manager"]),
      );

      expect(updated).toBeDefined();
      const update = harness.jobFindByIdAndUpdate.mock.calls[0][1] as {
        $set: Record<string, unknown>;
      };
      expect(update.$set["status"]).toBe("cancelled");
    },
  );

  it.each(["qc_pending", "completed", "cancelled"] as const)(
    "refuses cancelling a job in status %s",
    async (status) => {
      const job = makeJobDoc({ status });
      const harness = makeHarness(job, makeOrderDoc());

      await expect(
        harness.service.cancelJob(String(job._id), makeCtx(["store_manager"])),
      ).rejects.toThrow(UnprocessableEntityException);
    },
  );

  it("refuses cancellation by a caller below store_manager", async () => {
    const job = makeJobDoc({ status: "created" });
    const harness = makeHarness(job, makeOrderDoc());

    await expect(
      harness.service.cancelJob(String(job._id), makeCtx(["store_staff"])),
    ).rejects.toThrow(ForbiddenException);
  });
});

// ─── Creation flow ───────────────────────────────────────────────────────────

describe("ProductionService.createJob", () => {
  it("creates the job, transitions the Order to in_production, enqueues the production_started notification and the production_job_created audit job", async () => {
    const job = makeJobDoc({ status: "created" });
    const order = makeOrderDoc({ status: "confirmed", version: 2 });
    const harness = makeHarness(job, order);

    await harness.service.createJob(orderId, null, {
      storeId,
      countryId: oid(),
      dueDate: new Date(Date.now() + 86_400_000).toISOString(),
      stages: [{ name: "cutting", status: "pending" }],
      materials: [],
    });

    expect(harness.jobCreate).toHaveBeenCalledTimes(1);

    const orderFilter = harness.orderFindOneAndUpdate.mock.calls[0][0] as Record<string, unknown>;
    const orderUpdate = harness.orderFindOneAndUpdate.mock.calls[0][1] as {
      $set: Record<string, unknown>;
    };
    expect(orderFilter["version"]).toBe(2);
    expect(orderUpdate.$set["status"]).toBe("in_production");

    expect(harness.queueAdd).toHaveBeenCalledWith(
      "production_started",
      expect.objectContaining({ orderId }),
      expect.anything(),
    );
    expect(harness.auditEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({ action: "production_job_created" }),
    );
  });

  it("transitions a quote_accepted CustomRequest to in_production when the job is created", async () => {
    const job = makeJobDoc({ status: "created" });
    const order = makeOrderDoc({ status: "confirmed" });
    const harness = makeHarness(job, order);
    const customRequestId = oid();

    await harness.service.createJob(orderId, customRequestId, {
      storeId,
      countryId: oid(),
      dueDate: new Date(Date.now() + 86_400_000).toISOString(),
    });

    const filter = harness.customRequestFindOneAndUpdate.mock.calls[0][0] as Record<string, unknown>;
    expect(filter["status"]).toBe("quote_accepted");
    const update = harness.customRequestFindOneAndUpdate.mock.calls[0][1] as {
      $set: Record<string, unknown>;
    };
    expect(update.$set["status"]).toBe("in_production");
  });
});
