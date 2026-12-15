import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { compareVersions } from "./commands/update.js";
import type { CommandOutput, JsonErrorEnvelope } from "./types.js";

export function jsonErrorEnvelope(
  command: string | null,
  error: JsonErrorEnvelope["error"]
): string {
  return JSON.stringify(
    { ok: false, command, error, exitCode: 1 } satisfies JsonErrorEnvelope,
    null,
    2
  );
}

function jsonEnvelope(output: CommandOutput): string {
  const exitCode = output.exitCode ?? 0;
  return JSON.stringify(
    { ok: exitCode === 0, command: output.command, data: output.data, exitCode },
    null,
    2
  );
}

type Changes = {
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
  ignored: number;
};

function describeChanges(changes: Changes | null) {
  if (!changes) return "unknown";
  const parts = Object.entries(changes)
    .filter(([, count]) => count > 0)
    .map(([label, count]) => `${count} ${label}`);
  return parts.length > 0 ? parts.join(", ") : "clean";
}

/** Text output is for people; agents should pass --json. */
function renderText(output: CommandOutput): string[] {
  switch (output.command) {
    case "create": {
      const { data } = output;
      return [
        `${data.dryRun ? "Would create" : "Created"} ${data.ticket} at ${data.path} on ${data.branch}`,
        ...data.members.map(
          (member) =>
            `  ${member.id}: ${member.path} from origin/${member.base}${member.baseCommit ? ` (${member.baseCommit.slice(0, 12)})` : ""}${member.fetched ? ", fetched" : ""}`
        ),
      ];
    }
    case "status": {
      const { data } = output;
      return [
        `${data.ticket}: ${data.ready ? "ready" : "not ready"} at ${data.path} (branch ${data.branch})`,
        ...data.members.flatMap((member) => [
          `  ${member.id}: ${member.worktree}, ${member.branch ?? "no branch"} at ${member.head?.slice(0, 12) ?? "-"}, ${describeChanges(member.changes)}; base origin/${member.base.branch} (${member.base.commit.slice(0, 12)})`,
          ...member.blockers.map((blocker) => `    ${blocker.code}: ${blocker.message}`),
        ]),
      ];
    }
    case "list":
      return output.data.workspaces.length === 0
        ? ["No workspaces."]
        : output.data.workspaces.map((workspace) =>
            workspace.state === "recorded"
              ? `${workspace.ticket}  ${workspace.branch}  ${workspace.members.map((member) => (member.state === "active" ? member.id : `${member.id} (${member.state})`)).join(", ")}  ${workspace.path}`
              : `${workspace.ticket}  invalid: ${workspace.message}`
          );
    case "remove": {
      const { data } = output;
      const verb = {
        preview: "Would remove",
        blocked: "Blocked removing",
        removed: "Removed",
        partial: "Partially removed",
      }[data.status];
      return [
        `${verb} ${data.ticket} at ${data.path}`,
        ...data.blockers.map(
          (blocker) =>
            `  blocked${blocker.member ? ` (${blocker.member})` : ""}: ${blocker.message}`
        ),
        ...data.members.map(
          (member) =>
            `  ${member.id}: worktree ${member.worktree} (${describeChanges(member.changes)}); branch ${member.branch.name} ${member.branch.outcome}${member.branch.reason ? ` (${member.branch.reason})` : ""}${member.branch.tip ? ` at ${member.branch.tip}` : ""}`
        ),
        ...(data.leftovers.length > 0
          ? [`  kept unrecognized files: ${data.leftovers.join(", ")}`]
          : []),
      ];
    }
    case "repo add":
      return [
        `${output.data.dryRun ? "Would register" : output.data.action === "registered" ? "Registered" : "Already registered"} ${output.data.repository.id}: ${output.data.repository.remoteUrl}`,
      ];
    case "repo list":
      return output.data.repositories.length === 0
        ? ["No repositories."]
        : output.data.repositories.map(
            (repo) =>
              `${repo.id}  ${repo.remoteUrl}  base: ${repo.baseBranch ?? "remote HEAD"}${repo.tags.length ? `  tags: ${repo.tags.join(", ")}` : ""}`
          );
    case "repo set":
      return [
        `Updated ${output.data.repository.id}: base ${output.data.repository.baseBranch ?? "remote HEAD"}, tags ${output.data.repository.tags.join(", ") || "none"}`,
      ];
    case "repo remove":
      return [
        `${output.data.dryRun ? "Would unregister" : "Unregistered"} ${output.data.repository.id}; its store is kept at ${output.data.repository.store.path}`,
      ];
    case "config show":
      return [
        `home: ${output.data.home}`,
        `worktreesRoot: ${output.data.worktreesRoot}`,
        `trustedWorktreesRoots: ${output.data.trustedWorktreesRoots.join(", ")}`,
        `extraInstructions: ${output.data.extraInstructions ? `${Buffer.byteLength(output.data.extraInstructions)} bytes` : "none"}`,
      ];
    case "config set":
      return [`Set ${output.data.key} to ${output.data.value} for future workspaces`];
    case "guidance set":
    case "guidance clear":
      return [`Extra instructions for future workspaces: ${output.data.bytes} bytes`];
    case "guidance preview":
    case "docs":
    case "skill show":
      return [output.data.content];
    case "skill path":
      return Object.entries(output.data).map(([key, value]) => `${key}: ${value}`);
    case "skill export":
      return [`Exported ${output.data.files.length} skill files to ${output.data.skillPath}`];
    case "skill install":
      return [
        output.data.installed
          ? `Installed the outpost agent skill (${output.data.installedVersion ?? output.data.cliVersion}).`
          : "Installed the outpost agent skill for the picked agents; no canonical copy landed in ~/.agents/skills.",
      ];
    case "skill remove":
      return ["Removed the outpost agent skill."];
    case "skill status":
      return [
        `agent skill: ${output.data.installed ? "installed" : "not installed"}`,
        `installedVersion: ${output.data.installedVersion ?? "none"}`,
        `cliVersion: ${output.data.cliVersion}`,
        `choice: ${output.data.choice ?? "none"}`,
        `agents: ${output.data.agents.length > 0 ? output.data.agents.join(", ") : "none"}`,
        `matchesBundled: ${output.data.matchesBundled ? "yes" : "no"}`,
      ];
    case "update": {
      const { data } = output;
      const method =
        data.installMethod === "global-npm"
          ? "global npm install"
          : data.installMethod === "unsupported"
            ? "unsupported install method"
            : "unknown install method";
      const stoppedNote = data.managerStopped ? " The Outpost UI was stopped." : "";
      if (data.check && data.code !== "update-check-failed") {
        const headline =
          data.updateAvailable && data.to !== null && compareVersions(data.to, data.from) < 0
            ? `Channel switch available: outpost ${data.from} → ${data.to} (${data.channel} channel, ${method}).`
            : data.updateAvailable
              ? `Update available: outpost ${data.from} → ${data.to} (${data.channel} channel, ${method}).`
              : `No update available: outpost ${data.from} (${data.channel} channel, ${method}).`;
        const note = data.code
          ? [`An actual update would currently be refused (${data.code}).`]
          : [];
        return [headline, ...note];
      }
      if (data.code === "unsupported-install")
        return [
          `This outpost is not a global npm installation, so it cannot update itself. Run: npm install -g @abijith-suresh/outpost@${data.to ?? "latest"}`,
        ];
      if (data.code === "no-stable-release")
        return [
          `Update refused: ${data.to ?? `the ${data.channel} channel`} is a placeholder with no usable release (installed ${data.from}). Nothing was changed.`,
        ];
      if (data.code === "downgrade")
        return [
          `Update refused: ${data.to} is older than the installed ${data.from} on the ${data.channel} channel. Pass --channel ${data.channel} to downgrade explicitly, or leave the channel inferred. Nothing was changed.`,
        ];
      if (data.code === "update-check-failed")
        return [`Could not check the ${data.channel} channel for updates. Nothing was changed.`];
      if (data.code === "manager-stop-failed")
        return [
          "Could not stop the Outpost UI cleanly, so nothing was updated. Run outpost ui stop, then run update again.",
        ];
      if (data.code === "install-failed")
        return [
          `npm install of outpost ${data.to ?? ""} failed.${stoppedNote} Recovery command: npm install -g @abijith-suresh/outpost@${data.reportedVersion ?? data.from}`,
        ];
      if (data.code === "verify-failed")
        return [
          `Installed outpost ${data.to ?? ""} but verification failed; the files were updated.${stoppedNote} Recovery command: npm install -g @abijith-suresh/outpost@${data.to ?? data.from}`,
        ];
      if (data.code === "skill-refresh-failed")
        return [
          `Updated outpost ${data.from} → ${data.to} (${data.channel} channel), but the agent skill could not be refreshed. Run outpost skill install.`,
        ];
      if (data.updated)
        return [
          `Updated outpost ${data.from} → ${data.to} (${data.channel} channel)${data.skillRefreshed ? "; agent skill refreshed" : ""}.`,
        ];
      if (data.to !== null && data.to === data.from)
        return [`outpost ${data.from} is up to date on the ${data.channel} channel.`];
      return [
        `Update available: outpost ${data.from} → ${data.to} (${data.channel} channel). Run outpost update to install it.`,
      ];
    }
    case "doctor":
      return [
        `outpost doctor: ${output.data.status}`,
        `home: ${output.data.home}`,
        `git: ${output.data.git ?? "not found"}`,
        ...(output.data.lock
          ? [`lock held: ${output.data.lock.path} ${output.data.lock.owner}`]
          : []),
        ...output.data.repositories.map((repo) => `repository ${repo.id}: ${repo.state}`),
        ...output.data.problems.map((problem) => `problem (${problem.reason}): ${problem.message}`),
      ];
    case "describe":
      return [JSON.stringify(output.data, null, 2)];
  }
}

export function printCommandOutput(output: CommandOutput, asJson: boolean): Effect.Effect<void> {
  return asJson
    ? Console.log(jsonEnvelope(output))
    : Effect.forEach(renderText(output), (line) => Console.log(line)).pipe(Effect.asVoid);
}
