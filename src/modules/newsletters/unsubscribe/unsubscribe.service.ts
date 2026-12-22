import { Injectable, BadRequestException } from "@nestjs/common";
import * as jwt from "jsonwebtoken";

export const UNSUBSCRIBE_TOKEN_EXPIRY = "90d";

/**
 * UnsubscribeService – signs and verifies one-click unsubscribe JWTs
 * directly via jsonwebtoken (HS256, shared jwtSecret).
 * Requirements: 44.1, 44.2, 44.3, 44.4
 */
@Injectable()
export class UnsubscribeService {
  constructor(
    private readonly secretProvider: () => string,
    /** Sink of processed unsubscribes; wired to Suppression collection. */
    private readonly onUnsubscribed: (
      email: string,
      campaignId: string,
    ) => Promise<void> | void = async () => undefined,
  ) {}

  private secret(): string {
    return this.secretProvider();
  }

  async generateToken(email: string, campaignId: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      jwt.sign(
        { email, campaignId },
        this.secret(),
        { expiresIn: UNSUBSCRIBE_TOKEN_EXPIRY },
        (err, token) => {
          if (err || !token) reject(err ?? new Error("sign failed"));
          else resolve(token);
        },
      );
    });
  }

  async verifyToken(
    token: string,
  ): Promise<{ email: string; campaignId: string }> {
    return new Promise<{ email: string; campaignId: string }>(
      (resolve, reject) => {
        jwt.verify(
          token,
          this.secret(),
          (
            err: jwt.VerifyErrors | null,
            decoded: string | jwt.JwtPayload | undefined,
          ) => {
            if (err || !decoded || typeof decoded === "string") {
              reject(
                new BadRequestException("Invalid or expired unsubscribe token"),
              );
              return;
            }
            const payload = decoded as { email?: string; campaignId?: string };
            if (!payload.email || !payload.campaignId) {
              reject(
                new BadRequestException("Invalid or expired unsubscribe token"),
              );
              return;
            }
            resolve({ email: payload.email, campaignId: payload.campaignId });
          },
        );
      },
    );
  }

  async processUnsubscribe(token: string): Promise<void> {
    const { email, campaignId } = await this.verifyToken(token);
    await this.onUnsubscribed(email, campaignId);
  }
}
