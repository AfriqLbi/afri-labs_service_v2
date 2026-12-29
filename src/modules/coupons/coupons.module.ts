import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { Coupon, CouponSchema } from "./schemas/coupon.schema";
import { CouponUsage, CouponUsageSchema } from "./schemas/coupon-usage.schema";
import { CouponsService } from "./coupons.service";
import {
  CouponsController,
  PromotionsCompatController,
} from "./coupons.controller";

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Coupon.name, schema: CouponSchema },
      { name: CouponUsage.name, schema: CouponUsageSchema },
    ]),
  ],
  controllers: [CouponsController, PromotionsCompatController],
  providers: [CouponsService],
  exports: [CouponsService],
})
export class CouponsModule {}
