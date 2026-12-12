import type { ErrorDetails } from "./error-reasons.js";
import type { DescribeData } from "./machine-contract.js";
import type { ResultData } from "./result-schemas.js";

type CommandData = ResultData & { describe: DescribeData };
export type CommandOutput<K extends keyof CommandData = keyof CommandData> = {
  [C in K]: { command: C; data: CommandData[C]; exitCode?: 0 | 1 };
}[K];

export const CLI_ERROR_CODES = [
  "INVALID_ARGUMENT",
  "UNKNOWN_COMMAND",
  "CREATE_FAILED",
  "STATUS_FAILED",
  "LIST_FAILED",
  "REMOVE_FAILED",
  "REPO_ADD_FAILED",
  "REPO_LIST_FAILED",
  "REPO_SET_FAILED",
  "REPO_REMOVE_FAILED",
  "CONFIG_FAILED",
  "GUIDANCE_FAILED",
  "DOCTOR_FAILED",
] as const;

export type CliErrorCode = (typeof CLI_ERROR_CODES)[number];

export interface JsonErrorEnvelope {
  ok: false;
  command: string | null;
  error: Partial<ErrorDetails> & { code: CliErrorCode; message: string };
  exitCode: 1;
}
