/**
 * Feature: labi-backend-phase4
 * Property 4: Unsubscribe Token Round-Trip
 * Validates: Requirements 44.1
 */
import * as fc from "fast-check";
import { UnsubscribeService } from "./unsubscribe.service";

const emailArb = fc
  .string({ minLength: 1, maxLength: 10 })
  .map((s) => `${s.replace(/[^a-zA-Z0-9]/g, "a")}@example.io`);

function makeService(secret: string): UnsubscribeService {
  return new UnsubscribeService(() => secret);
}

describe("Unsubscribe token round-trip", () => {
  it("Property 4: sign → verify recovers email and campaignId exactly", async () => {
    const service = makeService("test-secret");
    await fc.assert(
      fc.asyncProperty(emailArb, fc.uuid(), async (email, campaignId) => {
        const token = await service.generateToken(email, campaignId);
        const payload = await service.verifyToken(token);
        expect(payload.email).toBe(email);
        expect(payload.campaignId).toBe(campaignId);
      }),
      { numRuns: 100 },
    );
  });

  it("rejects tokens signed with a different secret", async () => {
    const signer = makeService("secretA");
    const verifier = makeService("secretB");
    const token = await signer.generateToken("a@b.co", "camp1");
    await expect(verifier.verifyToken(token)).rejects.toThrow();
  });
});
