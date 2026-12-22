import * as Data from "effect/Data";
import {
  type ErrorReason,
  type FailureDetails,
  failure,
  type OutpostFailure,
} from "../protocol.js";

export class OutpostError extends Data.TaggedError("OutpostError")<OutpostFailure> {}

export function outpostError(
  reason: ErrorReason,
  message: string,
  action?: string,
  details?: FailureDetails
) {
  return new OutpostError(failure(reason, message, action, details));
}

export function asOutpostError(fallback: ErrorReason = "operation-failed") {
  return (error: { readonly message: string }) =>
    error instanceof OutpostError ? error : outpostError(fallback, error.message);
}
