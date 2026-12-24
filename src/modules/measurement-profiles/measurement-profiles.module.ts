import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import {
  MeasurementProfile,
  MeasurementProfileSchema,
} from "./schemas/measurement-profile.schema";
import { MeasurementProfilesService } from "./measurement-profiles.service";
import { MeasurementProfilesController } from "./measurement-profiles.controller";

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: MeasurementProfile.name, schema: MeasurementProfileSchema },
    ]),
  ],
  controllers: [MeasurementProfilesController],
  providers: [MeasurementProfilesService],
  exports: [MeasurementProfilesService],
})
export class MeasurementProfilesModule {}
