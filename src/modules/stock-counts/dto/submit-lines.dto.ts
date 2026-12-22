import { IsArray, IsInt, IsMongoId, Min, ValidateNested } from "class-validator";
import { Type } from "class-transformer";

export class SubmitLineEntryDto {
  @IsMongoId()
  variantId!: string;

  @IsInt()
  @Min(0)
  countedQty!: number;
}

export class SubmitLinesDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SubmitLineEntryDto)
  entries!: SubmitLineEntryDto[];
}
