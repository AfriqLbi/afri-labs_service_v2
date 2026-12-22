import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { AlterationRequest, AlterationRequestSchema } from "./schemas/alteration-request.schema";
import { AlterationsService } from "./alterations.service";
import { AlterationsController } from "./alterations.controller";
import { AuditModule } from "../../core/audit/audit.module";

@Module({
  imports: [
    MongooseModule.forFeature([{ name: AlterationRequest.name, schema: AlterationRequestSchema }]),
    AuditModule,
  ],
  controllers: [AlterationsController],
  providers: [AlterationsService],
  exports: [AlterationsService],
})
export class AlterationsModule {}
