import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { StoreCredit, StoreCreditSchema } from "./schemas/store-credit.schema";
import { StoreCreditService } from "./store-credit.service";
import { StoreCreditController } from "./store-credit.controller";

@Module({
  imports: [
    MongooseModule.forFeature([{ name: StoreCredit.name, schema: StoreCreditSchema }]),
  ],
  controllers: [StoreCreditController],
  providers: [StoreCreditService],
  exports: [StoreCreditService],
})
export class StoreCreditModule {}
