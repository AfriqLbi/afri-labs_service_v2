import { Controller, Get } from "@nestjs/common";
import { InjectConnection } from "@nestjs/mongoose";
import { Connection } from "mongoose";
import { Public } from "../../shared/decorators/public.decorator";

/**
 * HealthController – liveness + readiness probes for Render and load
 * balancers. Both endpoints are unauthenticated.
 *
 * GET /health        – quick liveness: always 200 if the process is up
 * GET /health/ready  – readiness: 200 when MongoDB is reachable, 503 otherwise
 */
@Controller("health")
export class HealthController {
  constructor(
    @InjectConnection()
    private readonly db: Connection,
  ) {}

  @Public()
  @Get()
  liveness(): { status: string; timestamp: string } {
    return { status: "ok", timestamp: new Date().toISOString() };
  }

  @Public()
  @Get("ready")
  async readiness(): Promise<{ status: string; db: string }> {
    const dbState = this.db.readyState === 1 ? "connected" : "disconnected";
    if (dbState !== "connected") {
      // Throw so NestJS returns a 500; Render marks the instance unhealthy
      throw new Error("MongoDB not connected");
    }
    return { status: "ok", db: dbState };
  }
}
