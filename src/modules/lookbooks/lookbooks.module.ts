import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { Lookbook, LookbookSchema } from "./schemas/lookbook.schema";
import { LookbooksService } from "./lookbooks.service";
import { LookbooksController } from "./lookbooks.controller";

@Module({
  imports: [
    MongooseModule.forFeature([{ name: Lookbook.name, schema: LookbookSchema }]),
  ],
  controllers: [LookbooksController],
  providers: [LookbooksService],
  exports: [LookbooksService],
})
export class LookbooksModule {}
