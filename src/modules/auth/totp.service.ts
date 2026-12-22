import { Injectable } from "@nestjs/common";
import { generateSecret, generateURI, verifySync } from "otplib";

@Injectable()
export class TotpService {
  generateSecret(): { secret: string; otpauth: string } {
    const secret = generateSecret();
    const otpauth = generateURI({
      secret,
      label: "user",
      issuer: "Labi",
    });
    return { secret, otpauth };
  }

  verify(secret: string, token: string): boolean {
    const result = verifySync({ token, secret });
    return result.valid;
  }
}
