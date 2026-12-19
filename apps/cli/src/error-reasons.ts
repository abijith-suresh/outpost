import { type ErrorReason, RECOVERY } from "./protocol.js";

export type { ErrorReason };

export function reasonDetails(reason: ErrorReason) {
  const [retryable, action] = RECOVERY[reason];
  return { reason, retryable, action };
}
