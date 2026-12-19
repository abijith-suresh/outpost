import { timingSafeEqual } from "node:crypto";
import { secret } from "../shared/runtime.js";

export function equal(value: string, expected: string) {
  return (
    Buffer.byteLength(value) === Buffer.byteLength(expected) &&
    timingSafeEqual(Buffer.from(value), Buffer.from(expected))
  );
}

export class BrowserSession {
  private proof = "";
  private validUntil = 0;
  private bearer = "";
  private expires = 0;
  private touched = 0;

  issue() {
    this.proof = secret();
    this.validUntil = Date.now() + 5 * 60_000;
    return this.proof;
  }

  pair(proof: string) {
    if (!this.proof || Date.now() >= this.validUntil || !equal(proof, this.proof)) return;
    this.proof = "";
    this.bearer = secret();
    this.touched = Date.now();
    this.expires = this.touched + 2 * 60 * 60_000;
    return { bearer: this.bearer, expiresAt: new Date(this.expires).toISOString() };
  }

  accepts(authorization: string) {
    const now = Date.now();
    if (
      now >= this.expires ||
      now - this.touched >= 20 * 60_000 ||
      !equal(authorization, `Bearer ${this.bearer}`)
    )
      return false;
    this.touched = now;
    return true;
  }
}
