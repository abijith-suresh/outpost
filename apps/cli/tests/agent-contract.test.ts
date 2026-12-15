import { writeFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vitest";
import {
  CONTRACT_VERSION,
  type CommandSpec,
  findCommand,
  parseCommandInput,
} from "../src/command-spec.ts";

const command = (path: string[]) => findCommand(path) as CommandSpec;

import { DescribeResultSchema, describeCommand, ErrorSchema } from "../src/machine-contract.ts";
import { ResultSchemas } from "../src/result-schemas.ts";
import { createRemote, path, runCli, setupAfterEach, useHome, version } from "./helpers.ts";

setupAfterEach();

/** Runs a command and checks its envelope against both the runtime and published schemas. */
function capture() {
  const info = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  return async (args: string[], expected = 0) => {
    info.mockClear();
    error.mockClear();
    expect(await runCli([...args, "--json"]), args.join(" ")).toBe(expected);
    const isError = error.mock.calls.length > 0;
    const calls = isError ? error.mock.calls : info.mock.calls;
    expect(calls).toHaveLength(1);
    const output = JSON.parse(String(calls[0]?.[0]));
    if (isError) Schema.decodeUnknownSync(ErrorSchema)(output.error);
    else if (output.command === "describe")
      Schema.decodeUnknownSync(DescribeResultSchema)(output.data);
    else
      Schema.decodeUnknownSync(ResultSchemas[output.command as keyof typeof ResultSchemas])(
        output.data
      );
    const name = output.command ?? args.slice(0, 2).join(" ");
    const jsonSchema = describeCommand(command(name.split(" "))).outputSchema;
    if (jsonSchema) {
      const validate = new Ajv2020({ strict: true }).compile(jsonSchema);
      expect(validate(output), JSON.stringify(validate.errors)).toBe(true);
      expect(validate({ ...output, exitCode: 9 })).toBe(false);
    }
    return output;
  };
}

describe("agent command contract", () => {
  it("describes versions, network use and normalized input", async () => {
    const run = capture();
    const all = await run(["describe"]);
    expect(all.data).toMatchObject({ contractVersion: CONTRACT_VERSION, cliVersion: version });
    expect((await run(["describe", "create"])).data).toMatchObject({
      network: "fetch",
      mutation: true,
      dryRun: true,
    });
    expect((await run(["describe", "status"])).data).toMatchObject({
      network: "none",
      mutation: false,
    });
    expect(parseCommandInput(command(["create"]), ["--repo", "a", "T-1", "--repo", "b"])).toEqual({
      arguments: { ticket: ["T-1"] },
      options: { "--repo": ["a", "b"] },
    });
    expect(() => parseCommandInput(command(["create"]), ["T-1"])).toThrow("--repo or --tag");
    expect(() => parseCommandInput(command(["remove"]), ["T-1", "--force", "--force"])).toThrow(
      "only be provided once"
    );
    const invalid = await run(["create", "T-1", "--repo", "a", "--unknown"], 1);
    expect(invalid.error).toMatchObject({
      code: "INVALID_ARGUMENT",
      reason: "invalid-arguments",
      retryable: false,
    });
  });

  it("publishes schemas matching every result of the ticket loop", async () => {
    const run = capture();
    useHome();
    const remote = createRemote("svc");
    await run(["config", "show"]);
    await run(["repo", "add", remote.url, "--dry-run"]);
    await run(["repo", "add", remote.url, "--tag", "web"]);
    await run(["repo", "list"]);
    await run(["repo", "set", "svc", "--base", "main"]);
    await run(["guidance", "preview", "T-1", "--repo", "svc"]);
    await run(["create", "T-1", "--repo", "svc", "--dry-run"]);
    const created = await run(["create", "T-1", "--tag", "web"]);
    await run(["status", "T-1"]);
    await run(["list"]);
    await run(["doctor"]);
    writeFileSync(path.join(created.data.members[0].path, "draft.txt"), "x");
    await run(["remove", "T-1", "--dry-run"], 1);
    await run(["remove", "T-1"], 1);
    expect((await run(["create", "T-1", "--repo", "svc"], 1)).error).toMatchObject({
      code: "CREATE_FAILED",
      reason: "workspace-exists",
    });
    await run(["remove", "T-1", "--force"]);
    await run(["repo", "remove", "svc"]);
    expect((await run(["status", "T-1"], 1)).error.reason).toBe("workspace-missing");
  });
});
