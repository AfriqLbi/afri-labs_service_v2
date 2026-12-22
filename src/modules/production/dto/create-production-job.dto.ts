import {
  IsString,
  IsOptional,
  IsDateString,
  IsArray,
  ValidateNested,
  IsIn,
  IsNumber,
  Min,
  IsNotEmpty,
} from "class-validator";
import { Type } from "class-transformer";

/**
 * DTO for a single production stage within a new ProductionJob.
 */
export class CreateProductionStageDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsIn(["pending", "in_progress", "done"])
  status?: "pending" | "in_progress" | "done";
}

/**
 * DTO for a material entry within a new ProductionJob.
 */
export class CreateProductionMaterialDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsNumber()
  @Min(0)
  qty!: number;

  @IsString()
  @IsNotEmpty()
  unit!: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

/**
 * CreateProductionJobDto
 *
 * Payload for `ProductionService.createJob()`.
 *
 * `orderId` and `customRequestId` are provided by the caller (typically the
 * `CreateProductionJobProcessor`), not from the HTTP body — they are included
 * here for the internal service API surface so that the processor can pass
 * them to the service uniformly.
 *
 * Requirements: 5.1, 5.2, 5.3
 */
export class CreateProductionJobDto {
  /**
   * ObjectId string of the Store the job belongs to.
   * Copied from the linked Order.
   */
  @IsString()
  @IsNotEmpty()
  storeId!: string;

  /**
   * ObjectId string of the Country the job belongs to.
   * Copied from the linked Order.
   */
  @IsString()
  @IsNotEmpty()
  countryId!: string;

  /**
   * Target completion date for the production job.
   */
  @IsDateString()
  dueDate!: string;

  /**
   * Optional tailor user ObjectId string to pre-assign.
   */
  @IsOptional()
  @IsString()
  assignedTailorId?: string;

  /**
   * Initial stage definitions (all start with status = 'pending').
   */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateProductionStageDto)
  stages?: CreateProductionStageDto[];

  /**
   * Initial materials list.
   */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateProductionMaterialDto)
  materials?: CreateProductionMaterialDto[];
}
