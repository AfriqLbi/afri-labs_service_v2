import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { StockCount, StockCountSchema } from "./schemas/stock-count.schema";
import {
  StockLevel,
  StockLevelSchema,
} from "../inventory/schemas/stock-level.schema";
import {
  StockMovement,
  StockMovementSchema,
} from "../inventory/schemas/stock-movement.schema";
import { StockCountsService } from "./stock-counts.service";
import { StockCountsController } from "./stock-counts.controller";
import { AuditModule } from "../../core/audit/audit.module";

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: StockCount.name, schema: StockCountSchema },
      { name: StockLevel.name, schema: StockLevelSchema },
      { name: StockMovement.name, schema: StockMovementSchema },
    ]),
    AuditModule,
  ],
  controllers: [StockCountsController],
  providers: [StockCountsService],
  exports: [StockCountsService],
})
export class StockCountsModule {}
