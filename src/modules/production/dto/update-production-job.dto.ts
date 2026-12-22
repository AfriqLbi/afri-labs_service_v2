import {
  IsArray,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";

/**
 * A single stage update addressed by its array index on the ProductionJob's
 * `stages` array (Task 8.4 / Requirement 5.4).
 */
export class UpdateProductionStageDto {
  @IsInt()
  @Min(0)
  stageIndex!: number;

  @IsIn(["pending", "in_progress", "done"])
  status!: "pending" | "in_progress" | "done";
}

/**
 * UpdateProductionJobDto — PATCH /api/v1/production-jobs/:id payload.
 *
 * Carries optional stage-status updates and an optional tailor assignment.
 * When all stages are `done` after the update, the service transitions the
 * job to `qc_pending` (Requirement 5.4).
 */
export class UpdateProductionJobDto {
  @IsArray()
  @ValidateNested({ each: true })
  @IsOptional()
  @Type(() => UpdateProductionStageDto)
  stages?: UpdateProductionStageDto[];

  @IsMongoId()
  @IsOptional()
  assignedTailorId?: string;

  @IsString()
  @IsOptional()
  notes?: string | null;
}
