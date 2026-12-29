import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import { Job } from "bullmq";
import { QUEUE_NAMES } from "../../../core/queues/queue-names";
import { GeoCurrencyService } from "../geo-currency.service";

const REFRESH_FX_JOB_NAME = "refresh_fx_rates";

/**
 * Consumes the repeatable `refresh_fx_rates` job on the `fx` queue every four
 * hours. Failures leave the previous rates in place; the staleRates flag on
 * /api/v1/geo/context surfaces prolonged outages to the storefront.
 */
@Processor(QUEUE_NAMES.FX)
export class RefreshFxProcessor extends WorkerHost {
  private readonly logger = new Logger(RefreshFxProcessor.name);

  constructor(private readonly geoCurrencyService: GeoCurrencyService) {
    super();
  }

  async process(job: Job): Promise<unknown> {
    if (job.name !== REFRESH_FX_JOB_NAME) return { skipped: true };
    const result = await this.geoCurrencyService.refreshRates();
    this.logger.log(`FX rates refreshed — ${result.updated} currencies`);
    return result;
  }
}
