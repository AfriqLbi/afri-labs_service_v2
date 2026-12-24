import {
  IsMongoId,
  IsString,
  IsNotEmpty,
  IsInt,
  IsOptional,
  IsDateString,
  IsEnum,
  IsEmail,
  Min,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { GROUP_ORDER_PAY_MODE_VALUES } from "../schemas/group-order.schema";

export class CreateGroupOrderDto {
  @ApiProperty() @IsMongoId() storeId!: string;
  @ApiProperty() @IsMongoId() countryId!: string;

  @ApiProperty({ description: "Group order display name" })
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiPropertyOptional({ description: "Event date the order targets" })
  @IsOptional()
  @IsDateString()
  eventDate?: string;

  @ApiProperty({ description: "Shared garment specification for the group" })
  @IsString()
  @IsNotEmpty()
  spec!: string;

  @ApiProperty({ description: "Join deadline (ISO date-time)" })
  @IsDateString()
  deadline!: string;

  @ApiProperty({ description: "Minimum total quantity to proceed", minimum: 1 })
  @IsInt()
  @Min(1)
  minQty!: number;

  @ApiProperty({ enum: GROUP_ORDER_PAY_MODE_VALUES })
  @IsEnum(GROUP_ORDER_PAY_MODE_VALUES)
  payMode!: "individual" | "collective";
}

export class JoinGroupOrderDto {
  @ApiProperty({ description: "Display name of the joining member" })
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiPropertyOptional({ description: "Authenticated member's user id" })
  @IsOptional()
  @IsMongoId()
  userId?: string;

  @ApiPropertyOptional({ description: "Guest contact email" })
  @IsOptional()
  @IsEmail()
  guestEmail?: string;
}

export class UpdateGroupOrderMemberDto {
  @ApiProperty({ description: "Member's individual garment spec override" })
  @IsString()
  @IsNotEmpty()
  individualSpec!: string;
}
