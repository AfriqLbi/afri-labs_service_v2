import { IsEnum, IsMongoId, IsOptional } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class InitializePaymentDto {
  @ApiProperty({ description: "Order ObjectId from POST /cart/checkout" })
  @IsMongoId()
  orderId!: string;

  @ApiPropertyOptional({
    enum: ["paystack", "flutterwave", "stripe"],
    description:
      "Gateway hint. Overridden automatically when the order currency is unsupported.",
  })
  @IsOptional()
  @IsEnum(["paystack", "flutterwave", "stripe"])
  provider?: "paystack" | "flutterwave" | "stripe";
}
