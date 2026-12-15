import { describe, expect, it, vi } from "vitest";

import { ALL_COMMANDS } from "../src/command-spec.ts";
import {
  createRemote,
  existsSync,
  fail,
  ok,
  path,
  runCli,
  setupAfterEach,
  useHome,
  version,
} from "./helpers.ts";

setupAfterEach();

const capture = () => ({
  out: vi
    .spyOn(console, "log")
    .mockImplementation(() => undefined)
    .mockClear(),
  err: vi
    .spyOn(console, "error")
    .mockImplementation(() => undefined)
    .mockClear(),
});

describe("command routing", () => {
  it("lists each registered command exactly once in top-level help", async () => {
    const { out } = capture();

    expect(await runCli([])).toBe(0);
    const helpText = String(out.mock.calls[0]?.[0]);
    for (const command of ALL_COMMANDS) {
      const escaped = command.path.join(" ").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // The name column is padded, so `ui` does not also match `ui stop`.
      expect(helpText.match(new RegExp(`^  ${escaped}(?:  |$)`, "gm")), escaped).toHaveLength(1);
    }
  });

  it("lets --help win over --json, --version and command execution", async () => {
    const { out, err } = capture();
    useHome();

    expect(await runCli(["remove", "TCK-1", "--json", "--help"])).toBe(0);
    expect(await runCli(["--help", "--version"])).toBe(0);
    expect(await runCli(["help", "create"])).toBe(0);
    expect(out).toHaveBeenCalledTimes(3);
    expect(err).not.toHaveBeenCalled();
    for (const [text] of out.mock.calls) {
      expect(String(text)).not.toBe(version);
      expect(() => JSON.parse(String(text))).toThrow();
    }
    expect(String(out.mock.calls[0]?.[0])).toMatch(/^Usage:\n {2}outpost remove <ticket>/);
  });

  it("prints the version instead of running a command", async () => {
    const { out } = capture();
    const home = useHome();

    expect(await runCli(["doctor", "--json", "--version"])).toBe(0);
    expect(out).toHaveBeenCalledWith(version);
    expect(existsSync(home)).toBe(false);
  });

  it("describes the registry in order", async () => {
    const data = await ok("describe");
    expect(data.commands.map((command: { path: string[] }) => command.path)).toEqual(
      ALL_COMMANDS.map((command) => command.path)
    );

    const create = await ok("describe", "create");
    expect(create).toMatchObject({ mutation: true, json: true, dryRun: true, network: "fetch" });
    expect(create.options.map((option: { name: string }) => option.name)).toEqual(
      expect.arrayContaining(["--repo", "--tag", "--offline", "--dry-run"])
    );
  });

  it.each([
    [["wat"], "UNKNOWN_COMMAND", null],
    [["describe", "wat"], "INVALID_ARGUMENT", "describe"],
    [["help", "wat"], "INVALID_ARGUMENT", "help"],
    [["doctor", "unexpected"], "INVALID_ARGUMENT", "doctor"],
    [["create", "TCK-1"], "INVALID_ARGUMENT", "create"],
  ])("returns a JSON error envelope for %j", async (args, code, command) => {
    const { out, err } = capture();

    expect(await runCli([...args, "--json"])).toBe(1);
    expect(out).not.toHaveBeenCalled();
    expect(JSON.parse(String(err.mock.calls[0]?.[0]))).toMatchObject({
      ok: false,
      command,
      error: { code },
      exitCode: 1,
    });
  });

  it.each(["--help", "--version", "--json"])(
    "rejects a duplicate %s before running anything",
    async (option) => {
      const home = useHome();
      const remote = createRemote("alpha");
      await ok("repo", "add", remote.url);
      const registry = path.join(home, "repos.json");
      const { out, err } = capture();

      expect(await runCli(["repo", "remove", "alpha", option, option])).toBe(1);
      expect(out).not.toHaveBeenCalled();
      expect(err).toHaveBeenCalledTimes(1);
      expect(existsSync(registry)).toBe(true);
      expect((await ok("repo", "list")).repositories).toHaveLength(1);
    }
  );

  it("reports state failures with the command's error code", async () => {
    useHome();
    expect(await fail("status", "TCK-1")).toMatchObject({
      code: "STATUS_FAILED",
      reason: "workspace-missing",
    });
  });
});
