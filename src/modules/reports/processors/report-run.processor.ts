import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Job } from "bullmq";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import {
  ReportRun,
  ReportRunDocument,
} from "../schemas/report-run.schema";
import {
  ReportBuilders,
  REPORT_COLUMNS,
} from "../services/report-builders/report-builders";

export interface ReportRunJobData {
  reportRunId: string;
}

/**
 * ReportRunProcessor – runs report jobs, converts rows to CSV, stores the
 * CSV in downloadUrl (data URL) and marks the run complete/failed.
 * Requirements: 48.3, 48.4
 */
@Processor(QUEUE_NAMES.REPORTS)
export class ReportRunProcessor extends WorkerHost {
  constructor(
    @InjectModel(ReportRun.name)
    private readonly reportRunModel: Model<ReportRunDocument>,
    private readonly builders: ReportBuilders,
  ) {
    super();
  }

  async process(job: Job<ReportRunJobData>): Promise<void> {
    if (job.name !== "run_report") return;
    const run = await this.reportRunModel
      .findById(job.data.reportRunId)
      .exec();
    if (!run || run.status === "complete") return;

    run.status = "running";
    await run.save();

    try {
      const rows = await this.builders.build({
        reportType: run.reportType,
        scopeType: run.scopeType,
        scopeId: String(run.scopeId),
        dateFrom: run.dateFrom,
        dateTo: run.dateTo,
      });
      const csv = toCsv(rows, REPORT_COLUMNS[run.reportType]);
      run.downloadUrl = `data:text/csv;base64,${Buffer.from(csv, "utf8").toString("base64")}`;
      run.status = "complete";
      await run.save();
    } catch (err) {
      run.status = "failed";
      run.errorMessage = err instanceof Error ? err.message : String(err);
      await run.save();
      // Re-throw so the job remains in the failed set (removeOnFail: false)
      throw err;
    }
  }
}

/**
 * CSV serialisation. Prefers the json2csv Parser when the package is
 * installed; otherwise falls back to an RFC4180-compatible writer with the
 * same column semantics.
 */
function toCsv(
  rows: Record<string, unknown>[],
  columns: string[],
): string {
  let parser: { parse: (rows: unknown) => string } | null = null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const json2csv = require("json2csv");
    const Ctor = json2csv.Parser ?? json2csv;
    parser = new Ctor({ fields: columns });
  } catch {
    parser = null;
  }
  if (parser) return parser.parse(rows);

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
