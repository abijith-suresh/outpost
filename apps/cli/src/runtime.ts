import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { installSkill } from "./commands/skill.js";
import { readSkillPreference, writeSkillPreference } from "./config.js";
import { run } from "./program.js";
import {
  parseSkillPromptAnswer,
  readPromptLine,
  SKILL_PROMPT,
  shouldOfferSkill,
} from "./skill-prompt.js";

export function runWithServices(argv: readonly string[], version: string): Promise<number> {
  return Effect.runPromise(run(argv, version).pipe(Effect.provide(NodeServices.layer)));
}

/**
 * Asks once, after a successful command, whether to install the agent skill. No answer stores
 * nothing; a failed install prints a hint. It never changes the command's exit code.
 */
function offerSkill(version: string) {
  return Effect.gen(function* () {
    if ((yield* readSkillPreference()) !== null) return;
    process.stdout.write(`${SKILL_PROMPT} `);
    const answer = yield* Effect.promise(() => readPromptLine());
    if (answer === null) return;
    if (!parseSkillPromptAnswer(answer))
      return yield* writeSkillPreference("declined", version).pipe(Effect.ignore);
    yield* installSkill(version).pipe(
      Effect.catch(() =>
        Console.error("Could not install the outpost agent skill. Run outpost skill install later.")
      )
    );
  }).pipe(Effect.ignore);
}

/** The warm path's equivalent of the prompt the binary entry point offers after a cold run. */
export function promptForSkill(version: string): Promise<void> {
  return Effect.runPromise(offerSkill(version).pipe(Effect.provide(NodeServices.layer)));
}

/** The binary entry point is the only path that may offer the first-run prompt. */
export function runMain(argv: readonly string[], version: string): void {
  NodeRuntime.runMain(
    run(argv, version).pipe(
      Effect.tap((exitCode) =>
        Effect.sync(() => {
          process.exitCode = exitCode;
        })
      ),
      Effect.tap((exitCode) =>
        exitCode === 0 && shouldOfferSkill(argv) ? offerSkill(version) : Effect.void
      ),
      Effect.provide(NodeServices.layer)
    )
  );
}
