// Mock otplib before import because its ESM dependencies cannot be transformed under ts-jest/CJS.
jest.mock("otplib", () => ({
  generateSecret: jest.fn().mockReturnValue("MOCKSECRET"),
  generateURI: jest
    .fn()
    .mockReturnValue("otpauth://totp/Labi:user?secret=MOCKSECRET&issuer=Labi"),
  verifySync: jest.fn().mockReturnValue({ valid: false }),
}));

import { TotpService } from "./totp.service";
import { generateSecret, generateURI, verifySync } from "otplib";

describe("TotpService", () => {
  const service = new TotpService();

  it("generateSecret returns a non-empty secret and otpauth URI", () => {
    const { secret, otpauth } = service.generateSecret();
    expect(typeof secret).toBe("string");
    expect(secret.length).toBeGreaterThan(0);
    expect(otpauth).toMatch(/^otpauth:\/\/totp\//);
    expect(generateSecret).toHaveBeenCalled();
    expect(generateURI).toHaveBeenCalled();
  });

  it("verify returns false for a wrong code", () => {
    (verifySync as jest.Mock).mockReturnValue({ valid: false });
    expect(service.verify("MOCKSECRET", "000000")).toBe(false);
  });
});
