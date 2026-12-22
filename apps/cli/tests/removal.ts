import { writeFileSync } from "node:fs";
import {
  createRemote,
  git,
  ok,
  path,
  type Remote,
  readJson,
  start,
  storeOf,
  useHome,
} from "./helpers.ts";

/** A created ticket with repositories `a` and `b`. */
export async function workspace() {
  const ticket = "TCK-1";
  const home = useHome();
  const remotes: Record<string, Remote> = { a: createRemote("a"), b: createRemote("b") };
  for (const remote of Object.values(remotes)) await ok("repo", "add", remote.url);
  const created = await ok("create", ticket, "--repo", "a", "--repo", "b");
  const pathOf = (id: string) => path.join(created.path, id);
  const commit = (id: string, file = "work.txt") => {
    writeFileSync(path.join(pathOf(id), file), `${id} ${file}\n`);
    git(pathOf(id), "add", file);
    git(
      pathOf(id),
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@e.invalid",
      "commit",
      "--quiet",
      "-m",
      file
    );
    return git(pathOf(id), "rev-parse", "HEAD");
  };
  /** Simulates the pull request merging: the remote's main gains the ticket commits. */
  const merge = (id: string) => {
    git(pathOf(id), "push", "--quiet", remotes[id].bare, `HEAD:refs/heads/main`);
  };
  const branchOf = (id: string) => {
    try {
      return git(
        storeOf(home, id),
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/feat/${ticket}`
      );
    } catch {
      return null;
    }
  };
  return {
    home,
    remotes,
    created,
    pathOf,
    commit,
    merge,
    branchOf,
    manifestFile: path.join(home, "workspaces", `${ticket}.json`),
  };
}

/** Removes as the manager does: review with a dry run, then confirm what was reviewed. */
export async function manager(ticket = "TCK-1") {
  const record = readJson(path.join(process.env.OUTPOST_HOME as string, ".daemon", "daemon.json"));
  const origin = `http://127.0.0.1:${record.port}`;
  const post = async (operation: string, body: unknown, bearer?: string) =>
    (
      await fetch(`${origin}/api/v1/${operation}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        },
        body: JSON.stringify(body),
      })
    ).json();
  const link = (await start(["ui", "--print"]).result).stdout.split("\n")[0];
  const { bearer } = (await post("pair", { proof: new URL(link).hash.slice(6) })).data;
  const flags = { ticket, force: true, offline: false, discard: {} };
  return {
    review: async () => (await post("remove", { input: { ...flags, dryRun: true } }, bearer)).data,
    confirm: (expect: string) =>
      post("remove", { input: { ...flags, dryRun: false, expect } }, bearer),
  };
}
