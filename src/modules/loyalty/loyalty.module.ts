import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { EventEmitterModule } from "@nestjs/event-emitter";
import {
  LoyaltyAccount,
  LoyaltyAccountSchema,
} from "./schemas/loyalty-account.schema";
import { EarnRule, EarnRuleSchema } from "./schemas/earn-rule.schema";
import {
  ReferralCode,
  ReferralCodeSchema,
} from "./schemas/referral-code.schema";
import { User, UserSchema } from "../auth/schemas/user.schema";
import { LoyaltyService } from "./services/loyalty.service";
import { ReferralService } from "./services/referral.service";
import { EarnRulesService } from "./services/earn-rules.service";
import { LoyaltyController } from "./controllers/loyalty.controller";
import { NotificationsModule } from "../notifications/notifications.module";

@Module({
  imports: [
    EventEmitterModule,
    NotificationsModule,
    MongooseModule.forFeature([
      { name: LoyaltyAccount.name, schema: LoyaltyAccountSchema },
      { name: EarnRule.name, schema: EarnRuleSchema },
      { name: ReferralCode.name, schema: ReferralCodeSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  providers: [LoyaltyService, ReferralService, EarnRulesService],
  controllers: [LoyaltyController],
  exports: [LoyaltyService, ReferralService, EarnRulesService],
})
export class LoyaltyModule {}
