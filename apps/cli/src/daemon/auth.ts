import { createHash, timingSafeEqual } from "node:crypto";
import { secret } from "../shared/runtime.js";

export function equal(value: string, expected: string) {
  return (
    Buffer.byteLength(value) === Buffer.byteLength(expected) &&
    timingSafeEqual(Buffer.from(value), Buffer.from(expected))
  );
}

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const linkMs = 5 * 60_000;
const maxLinks = 8;

/**
 * Each private link pairs one browser, once, within 5 minutes. Several links may be open at once.
 * Paired sessions last until the daemon stops; they live only in this process.
 */
export class BrowserSession {
  /** Digest of each unused proof to the time it expires. */
  private readonly links = new Map<string, number>();
  private readonly bearers = new Set<string>();

  issue() {
    const now = Date.now();
    for (const [key, validUntil] of this.links) if (validUntil <= now) this.links.delete(key);
    // Maps iterate in insertion order, so this drops the oldest link.
    if (this.links.size >= maxLinks) this.links.delete(this.links.keys().next().value as string);
    const proof = secret();
    this.links.set(digest(proof), now + linkMs);
    return proof;
  }

  pair(proof: string) {
    // Comparing fixed-length digests keeps the lookup free of timing differences in the proof.
    const key = digest(proof);
    const validUntil = this.links.get(key);
    if (validUntil === undefined) return;
    this.links.delete(key);
    if (Date.now() >= validUntil) return;
    const bearer = secret();
    this.bearers.add(digest(bearer));
    return { bearer };
  }

  accepts(authorization: string) {
    const bearer = /^Bearer ([a-f0-9]{64})$/.exec(authorization)?.[1];
    return bearer !== undefined && this.bearers.has(digest(bearer));
  }
}
