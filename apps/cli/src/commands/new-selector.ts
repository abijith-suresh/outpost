import process from "node:process";
import checkbox from "@inquirer/checkbox";

export type NewRepoOption = {
  id: string;
  name: string;
};

export type SelectReposInput = {
  availableRepos: ReadonlyArray<NewRepoOption>;
};

export type CheckboxPrompt = (
  config: Parameters<typeof checkbox<string>>[0],
  context?: Parameters<typeof checkbox<string>>[1]
) => Promise<string[]>;

export type SelectReposOptions = {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  signal?: AbortSignal;
  prompt?: CheckboxPrompt;
};

export class RepoSelectionCancelledError extends Error {
  constructor(message = "Repository selection cancelled; no workspace was created.") {
    super(message);
    this.name = "RepoSelectionCancelledError";
  }
}

type ReadableState = NodeJS.ReadableStream & {
  readableEnded?: boolean;
  destroyed?: boolean;
  closed?: boolean;
};

function isStreamClosed(stream: NodeJS.ReadableStream): boolean {
  const state = stream as ReadableState;
  return Boolean(state.readableEnded || state.destroyed || state.closed);
}

function isPromptCancellationError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  if (
    error.name === "ExitPromptError" ||
    error.name === "AbortPromptError" ||
    error.name === "CancelPromptError"
  ) {
    return true;
  }

  const code = "code" in error ? error.code : undefined;
  return code === "ERR_USE_AFTER_CLOSE";
}

export function buildRepoSelectionChoices(availableRepos: ReadonlyArray<NewRepoOption>) {
  return availableRepos.map((repo) => ({
    name: `${repo.name} (${repo.id})`,
    short: repo.name,
    value: repo.id,
    checked: false as const,
  }));
}

export async function selectReposForNew(
  input: SelectReposInput,
  options: SelectReposOptions = {}
): Promise<ReadonlyArray<string>> {
  if (input.availableRepos.length === 0) {
    throw new Error("No repos are available. Run `outpost repo add <path>` first.");
  }

  const inputStream = options.input ?? process.stdin;
  const outputStream = options.output ?? process.stdout;
  const prompt = options.prompt ?? checkbox;

  if (options.signal?.aborted || isStreamClosed(inputStream)) {
    throw new RepoSelectionCancelledError();
  }

  const controller = new AbortController();
  let settled = false;
  let eofTimer: ReturnType<typeof setImmediate> | undefined;

  const abortSelection = () => {
    if (!settled && !controller.signal.aborted) {
      controller.abort();
    }
  };

  // Defer EOF/close abort by one check tick so an immediately preceding Enter
  // keypress in a drained stream can complete its single validation microtask.
  const scheduleEofAbort = () => {
    if (settled || eofTimer !== undefined) {
      return;
    }
    eofTimer = setImmediate(() => {
      eofTimer = undefined;
      abortSelection();
    });
  };

  const onExternalAbort = () => abortSelection();
  const onSigint = () => abortSelection();
  const onInputEnd = () => scheduleEofAbort();
  const onInputClose = () => scheduleEofAbort();
  const onInputError = () => abortSelection();

  if (options.signal) {
    options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  inputStream.once("end", onInputEnd);
  inputStream.once("close", onInputClose);
  inputStream.once("error", onInputError);
  process.on("SIGINT", onSigint);

  try {
    const selectedIds = await prompt(
      {
        message: "Select repositories for this workspace:",
        required: true,
        choices: buildRepoSelectionChoices(input.availableRepos),
      },
      {
        input: inputStream,
        output: outputStream,
        signal: controller.signal,
        clearPromptOnDone: false,
      }
    );

    const selectedSet = new Set(selectedIds);
    const orderedIds = input.availableRepos
      .filter((repo) => selectedSet.has(repo.id))
      .map((repo) => repo.id);

    if (orderedIds.length === 0) {
      throw new Error("At least one repository must be selected.");
    }

    return orderedIds;
  } catch (error) {
    if (
      error instanceof RepoSelectionCancelledError ||
      controller.signal.aborted ||
      isPromptCancellationError(error)
    ) {
      throw new RepoSelectionCancelledError();
    }
    throw error;
  } finally {
    settled = true;
    if (eofTimer !== undefined) {
      clearImmediate(eofTimer);
    }
    if (options.signal) {
      options.signal.removeEventListener("abort", onExternalAbort);
    }
    inputStream.removeListener("end", onInputEnd);
    inputStream.removeListener("close", onInputClose);
    inputStream.removeListener("error", onInputError);
    process.removeListener("SIGINT", onSigint);
  }
}
