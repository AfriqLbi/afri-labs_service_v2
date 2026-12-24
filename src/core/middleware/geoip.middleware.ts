import { Injectable, NestMiddleware, Logger } from "@nestjs/common";
import { Request, Response, NextFunction } from "express";
import * as geoip from "geoip-lite";

/**
 * GeoIpMiddleware — attaches `req.detectedCountryIso` to every request.
 *
 * Detection order:
 *   1. `CF-IPCountry` header (Cloudflare CDN — present in production, fastest).
 *   2. `X-Forwarded-For` → first IP → geoip.lookup() (reverse proxy / local dev).
 *   3. `req.socket.remoteAddress` as final fallback.
 *
 * The detected value is a 2-letter ISO 3166-1 alpha-2 code or `null` when
 * detection fails (loopback, private ranges, unknown IPs).
 *
 * This middleware never throws — geolocation failure is silently swallowed and
 * treated as `null`. It is purely advisory: the client remains free to override
 * the country selection.
 */
@Injectable()
export class GeoIpMiddleware implements NestMiddleware {
  private readonly logger = new Logger(GeoIpMiddleware.name);

  use(req: Request & { detectedCountryIso?: string | null }, _res: Response, next: NextFunction): void {
    try {
      req.detectedCountryIso = this.detect(req);
    } catch (err) {
      this.logger.debug(`GeoIP detection failed: ${String(err)}`);
      req.detectedCountryIso = null;
    }
    next();
  }

  private detect(req: Request): string | null {
    // 1. Cloudflare sets this header to the visitor's country ISO code.
    const cfCountry = req.headers["cf-ipcountry"];
    if (cfCountry && typeof cfCountry === "string" && cfCountry !== "XX") {
      return cfCountry.toUpperCase();
    }

    // 2. X-Forwarded-For from a trusted reverse proxy (first IP in the chain).
    const forwarded = req.headers["x-forwarded-for"];
    const forwardedIp = Array.isArray(forwarded)
      ? forwarded[0]
      : typeof forwarded === "string"
      ? forwarded.split(",")[0]
      : null;

    const ip = (forwardedIp ?? req.socket?.remoteAddress ?? "").trim();

    if (!ip || ip === "::1" || ip === "127.0.0.1") return null;

    const geo = geoip.lookup(ip);
    return geo?.country ?? null;
  }
}
