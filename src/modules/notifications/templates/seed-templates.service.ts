import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import {
  NotificationTemplate,
  NotificationTemplateDocument,
} from "../schemas/notification-template.schema";
import { SEED_TEMPLATES } from "./phase1-templates";
import {
  PHASE2_SEED_TEMPLATES,
  PHASE2_TEMPLATE_TYPES,
} from "./phase2-templates";
import {
  PHASE4_SEED_TEMPLATES,
  PHASE4_TEMPLATE_TYPES,
} from "./phase4-templates";

/**
 * TemplateSeederService — idempotent template seeding (Tasks 26.2, 17.2).
 *
 * On module init, upserts every Phase 1 and Phase 2 notification template
 * for locale 'en' (Requirements 34.2, 12.1–12.9). Each entry is written with
 * findOneAndUpdate({ type, locale }, { $set: { subject, htmlBody, textBody } },
 * { upsert: true, new: true }) so:
 *
 *  - re-running the app never duplicates rows (the unique { type, locale }
 *    compound index enforces this at the database layer as well), and
 *  - template content is refreshed on deploy without spawning duplicates.
 *
 * A failure seeding any single template is logged and skipped so a transient
 * database hiccup can never crash application startup.
 */
@Injectable()
export class TemplateSeederService implements OnModuleInit {
  private readonly logger = new Logger(TemplateSeederService.name);

  private readonly allTemplates = [
    ...SEED_TEMPLATES,
    ...PHASE2_SEED_TEMPLATES,
    ...PHASE4_SEED_TEMPLATES,
  ];

  constructor(
    @InjectModel(NotificationTemplate.name)
    private readonly templateModel: Model<NotificationTemplateDocument>,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.seed();
  }

  /**
   * Upsert every Phase 1 and Phase 2 template. Exposed publicly so tests
   * (and any future CLI seed command) can trigger the seed explicitly.
   */
  async seed(): Promise<{ attempted: number; succeeded: number }> {
    let succeeded = 0;
    for (const template of this.allTemplates) {
      try {
        await this.templateModel.findOneAndUpdate(
          { type: template.type, locale: template.locale },
          {
            $set: {
              subject: template.subject,
              htmlBody: template.htmlBody,
              textBody: template.textBody,
            },
          },
          { upsert: true, new: true },
        );
        succeeded += 1;
      } catch (err) {
        this.logger.error(
          `Failed to seed template '${template.type}' for locale '${template.locale}': ${String(err)}`,
        );
      }
    }
    this.logger.log(
      `Seeded ${succeeded}/${this.allTemplates.length} notification templates (${PHASE2_TEMPLATE_TYPES.length} Phase 2 and ${PHASE4_TEMPLATE_TYPES.length} Phase 4 types included)`,
    );
    return { attempted: this.allTemplates.length, succeeded };
  }
}
