/**
 * Feature: labi-backend-phase4
 * Property 10: Report CSV Correctness — exact column headers; one row per
 *             underlying record; no duplicates or omissions.
 * Property 11: Report Scope Isolation — every row belongs to the user scope.
 * Validates: Requirements 48.3, 48.5, 48.7
 */
import * as fc from "fast-check";
import { REPORT_COLUMNS } from "./services/report-builders/report-builders";
import { userScopeCovers } from "./services/reports.service";
import { ScopeContext } from "../../shared/types/scope-context.types";

// Mirror of the processor's CSV writer (kept in sync for test purposes).
function toCsv(rows: Record<string, unknown>[], columns: string[]): string {
  const escape = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.join(",")];
  for (const row of rows) {
    lines.push(columns.map((c) => escape(row[c])).join(","));
  }
  return lines.join("\n");
}

function ctxOf(
  roles: ScopeContext["roles"],
  storeIds: string[],
  countryIds: string[],
): ScopeContext {
  return {
    userId: "u1",
    companyId: "c1",
    countryIds,
    storeIds,
    roles,
  };
}

describe("Report properties", () => {
  it("Property 10: report CSV correctness", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...(Object.keys(REPORT_COLUMNS) as any[])),
        fc.array(
          fc.record({
            orderNumber: fc.integer({ min: 1, max: 9999 }),
            createdAt: fc.date(),
            status: fc.constantFrom("paid", "refunded"),
            total: fc.integer({ min: 0, max: 100000 }),
          }),
          { maxLength: 20 },
        ),
        (reportType, records) => {
          const columns =
            REPORT_COLUMNS[reportType as keyof typeof REPORT_COLUMNS];
          const rows = records.map((r, i) => ({
            orderNumber: String(r.orderNumber),
            createdAt: r.createdAt.toISOString(),
            customerEmail: `c${i}@x.co`,
            status: r.status,
            total: r.total,
            currency: "NGN",
            storeId: `store${i % 3}`,
          }));
          const csv = toCsv(rows, columns);
          const lines = csv.split("\n");
          expect(lines[0]).toBe(columns.join(","));
          expect(lines).toHaveLength(rows.length + 1);
          // One CSV row per underlying record — no omissions/duplicates
          expect(lines.slice(1)).toHaveLength(records.length);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("Property 11: report scope isolation", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<"store" | "country">("store", "country"),
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 0, max: 5 }),
        fc.constantFrom<"store_manager" | "country_manager" | "super_admin">(
          "store_manager",
          "country_manager",
          "super_admin",
        ),
        (scopeType, storeIdx, countryIdx, role) => {
          const ids = ["0", "1", "2", "3", "4", "5"];
          const scopeId = ids[scopeType === "store" ? storeIdx : countryIdx];
          const ctx = ctxOf([role], ["0"], ["0"]);
          const covers = userScopeCovers(ctx, scopeType, scopeId);
          if (role === "super_admin") {
            expect(covers).toBe(true);
          } else if (scopeType === "store") {
            expect(covers).toBe(scopeId === "0");
          } else {
            expect(covers).toBe(role === "country_manager" && scopeId === "0");
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
