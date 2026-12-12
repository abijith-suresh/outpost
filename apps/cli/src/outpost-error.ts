import * as Schema from "effect/Schema";
import { domainDetails, ERROR_REASONS, type ErrorReason, reasonDetails } from "./error-reasons.js";

const ErrorDetailFields = {
  reason: Schema.optional(Schema.Literals(ERROR_REASONS)),
  retryable: Schema.optional(Schema.Boolean),
  action: Schema.optional(Schema.String),
};

/** The one domain failure. Its reason, not its message, is the stable contract. */
export class OutpostError extends Schema.TaggedError<OutpostError>()("OutpostError", {
  ...ErrorDetailFields,
  message: Schema.String,
}) {}

export function outpostError(reason: ErrorReason, message: string, action?: string) {
  return new OutpostError({ ...reasonDetails(reason), ...(action ? { action } : {}), message });
}

/** Platform and other unclassified failures become domain failures with a fallback reason. */
export function asOutpostError(fallback: ErrorReason = "operation-failed") {
  return (error: { readonly message: string }) =>
    error instanceof OutpostError
      ? error
      : new OutpostError({ message: error.message, ...domainDetails(error, fallback) });
}
