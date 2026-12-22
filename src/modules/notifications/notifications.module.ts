import { Module } from "@nestjs/common";
import { BullModule } from "@nestjs/bullmq";
import { MongooseModule } from "@nestjs/mongoose";
import {
  NotificationTemplate,
  NotificationTemplateSchema,
} from "./schemas/notification-template.schema";
import { MessageLog, MessageLogSchema } from "./schemas/message-log.schema";
import {
  ConsentRecord,
  ConsentRecordSchema,
} from "./schemas/consent-record.schema";
import { Suppression, SuppressionSchema } from "./schemas/suppression.schema";
import { TemplateSeederService } from "./templates/seed-templates.service";
import { NotificationsService } from "./notifications.service";
import { SendEmailProcessor } from "./processors/send-email.processor";
import { ResendWebhookController } from "./resend-webhook.controller";
import { ConsentController } from "./consent.controller";
import { QUEUE_NAMES } from "../../core/queues/queue-names";
import { User, UserSchema } from "../auth/schemas/user.schema";

/**
 * NotificationsModule — owns the email dispatch persistence layer:
 * NotificationTemplate (Handlebars sources), MessageLog (append-only send
 * ledger), ConsentRecord (marketing consent), and Suppression (email
 * suppression list per Requirement 36.7).
 *
 * Task 26.2: TemplateSeederService idempotently upserts the seven Phase 1
 * 'en' templates on module init.
 *
 * Task 26.3: NotificationsService.enqueueEmail() pushes SendEmailJob onto
 * the notifications queue with 5-attempt retry budget.
 *
 * Task 26.4: SendEmailProcessor is the BullMQ worker that:
 *   - checks idempotency via MessageLog.idempotencyKey (Req 35.2)
 *   - checks suppression list (Req 36.2)
 *   - checks marketing consent when applicable (Req 36.4)
 *   - fetches and compiles Handlebars templates (Req 34.3)
 *   - dispatches via Resend API (Req 35.4)
 *   - writes MessageLog on completion (Req 35.3)
 *
 * Task 27.2: ConsentController exposes:
 *   - POST  /notifications/consent  — opt in  (Requirement 36.4, 36.5)
 *   - DELETE /notifications/consent — opt out (Requirement 36.5)
 *
 * Validates: Requirements 34.1, 34.2, 34.3, 35.1–35.4, 36.2–36.5, 36.7
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: NotificationTemplate.name, schema: NotificationTemplateSchema },
      { name: MessageLog.name, schema: MessageLogSchema },
      { name: ConsentRecord.name, schema: ConsentRecordSchema },
      { name: Suppression.name, schema: SuppressionSchema },
      { name: User.name, schema: UserSchema },
    ]),
    // Queue registration for @InjectQueue(QUEUE_NAMES.NOTIFICATIONS) inside
    // NotificationsService (Task 26.3 / Requirement 35.1).
    BullModule.registerQueue({ name: QUEUE_NAMES.NOTIFICATIONS }),
  ],
  providers: [TemplateSeederService, NotificationsService, SendEmailProcessor],
  exports: [NotificationsService],
  controllers: [ResendWebhookController, ConsentController],
})
export class NotificationsModule {}
