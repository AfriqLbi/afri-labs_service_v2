import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";

/**
 * RecordQcDto — POST /api/v1/production-jobs/:id/qc payload
 * (Task 8.4 / Requirements 5.5, 5.6).
 *
 * `passed` completes the job and transitions the Order to `ready`;
 * `failed` sends the job back to `in_progress` and increments reworkCount.
 */
export class RecordQcDto {
  @IsIn(["passed", "failed"])
  qcStatus!: "passed" | "failed";

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  notes?: string | null;
}
