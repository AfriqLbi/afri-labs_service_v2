import { Logger } from "@nestjs/common";
import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Job } from "bullmq";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import { ReportRun, ReportRunDocument } from "../schemas/report-run.schema";
import {
  ReportBuilders,
  REPORT_COLUMNS,
} from "../services/report-builders/report-builders";
import { NotificationsService } from "../../notifications/notifications.service";

export interface ReportRunJobData {
  reportRunId: string;
}

/**
 * ReportRunProcessor – runs report jobs, converts rows to CSV, stores the
 * CSV in downloadUrl and marks the run complete/failed. Sends a
 * report_ready notification after successful completion.
 * Requirements: 48.3, 48.4, 53.7
 */
@Processor(QUEUE_NAMES.REPORTS)
export class ReportRunProcessor extends WorkerHost {
  private readonly logger = new Logger(ReportRunProcessor.name);

  constructor(
    @InjectModel(ReportRun.name)
    private readonly reportRunModel: Model<ReportRunDocument>,
    private readonly builders: ReportBuilders,
    private readonly notificationsService: NotificationsService,
  ) {
    super();
  }

  async process(job: Job<ReportRunJobData>): Promise<void> {
    if (job.name !== "run_report") return;
    const run = await this.reportRunModel.findById(job.data.reportRunId).exec();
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

      // Notify the requester that their report is ready (Requirement 53.7)
      this.notificationsService
        .enqueueEmail({
          templateType: "report_ready",
          recipientEmail: "", // resolved at send time via requestedBy lookup
          data: {
            reportType: run.reportType,
            downloadUrl: run.downloadUrl,
            completedAt: new Date().toISOString(),
          },
          idempotencyKey: `report_ready:${String(run._id)}`,
          storeId: run.storeId?.toString(),
          countryId: run.countryId?.toString(),
        })
        .catch(() => undefined); // fire-and-forget
    } catch (err) {
      run.status = "failed";
      run.errorMessage = err instanceof Error ? err.message : String(err);
      await run.save();
      // Re-throw so the job remains in the failed set (removeOnFail: false)
      throw err;
    }
  }
}

function toCsv(rows: Record<string, unknown>[], columns: string[]): string {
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
