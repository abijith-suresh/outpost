import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type { OutpostConfig } from "./config.js";
import { asOutpostError, outpostError } from "./outpost-error.js";
import { validatePortableFilename } from "./path-safety.js";
import { writeJsonFileAtomic } from "./store.js";

export const MANIFEST_VERSION = 9;

export const CommitSchema = Schema.String.check(
  Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
);

/**
 * - pending: recorded before its worktree was created; never adopted or deleted by recovery.
 * - active: Outpost created its worktree and branch.
 * - retained: its worktree was removed and its branch kept, awaiting merge or approval.
 */
export const MemberStateSchema = Schema.Literals(["pending", "active", "retained"]);
export type MemberState = typeof MemberStateSchema.Type;

export const MemberSchema = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1)),
  remoteUrl: Schema.String,
  /** Base branch on the remote, fetched to refs/remotes/origin/<base>. */
  base: Schema.String.check(Schema.isMinLength(1)),
  baseCommit: CommitSchema,
  state: MemberStateSchema,
});
export type Member = typeof MemberSchema.Type;

export const ManifestSchema = Schema.Struct({
  version: Schema.Literal(MANIFEST_VERSION),
  ticket: Schema.String.check(Schema.isMinLength(1)),
  /** The one branch Outpost created in every member. */
  branch: Schema.String.check(Schema.isMinLength(1)),
  /** The workspaces root at creation; the folder is <root>/<ticket>. */
  root: Schema.String.check(Schema.isMinLength(1)),
  createdAt: Schema.String,
  members: Schema.Array(MemberSchema).check(Schema.isMinLength(1)),
}).check(
  Schema.makeFilter((manifest) =>
    new Set(manifest.members.map((member) => member.id)).size === manifest.members.length
      ? undefined
      : "member ids must be unique"
  )
);
export type Manifest = typeof ManifestSchema.Type;

export function validateTicket(ticket: string) {
  return validatePortableFilename("Ticket", ticket).pipe(
    Effect.andThen(
      ticket.startsWith(".") || ticket.length > 64
        ? Effect.fail(
            outpostError(
              "invalid-arguments",
              "Ticket must be at most 64 characters and not start with a dot."
            )
          )
        : Effect.void
    ),
    Effect.mapError(asOutpostError("invalid-arguments"))
  );
}

export function manifestsRoot(home: string) {
  return Effect.map(Path.Path, (path) => path.join(home, "workspaces"));
}

export function manifestPath(home: string, ticket: string) {
  return Effect.map(Path.Path, (path) => path.join(home, "workspaces", `${ticket}.json`));
}

export function workspacePath(manifest: Pick<Manifest, "root" | "ticket">) {
  return Effect.map(Path.Path, (path) => path.join(manifest.root, manifest.ticket));
}

export function memberPath(manifest: Pick<Manifest, "root" | "ticket">, id: string) {
  return Effect.map(Path.Path, (path) => path.join(manifest.root, manifest.ticket, id));
}

/** A manifest names its own root, but only configured roots grant any authority. */
export function trustRoot(config: OutpostConfig, manifest: Pick<Manifest, "root">) {
  return config.trustedWorktreesRoots.includes(manifest.root)
    ? Effect.void
    : Effect.fail(
        outpostError(
          "invalid-state",
          `Workspace root ${manifest.root} is not a configured workspaces root.`
        )
      );
}

function decodeManifest(text: string, file: string, ticket: string) {
  return Effect.gen(function* () {
    const raw = yield* Effect.try({
      try: () => JSON.parse(text) as unknown,
      catch: () => outpostError("invalid-state", `${file} is not valid JSON.`),
    });
    const version =
      typeof raw === "object" && raw !== null && "version" in raw ? raw.version : undefined;
    if (version !== MANIFEST_VERSION)
      return yield* Effect.fail(
        outpostError(
          "unsupported-state",
          `${file} uses ${typeof version === "number" ? `manifest version ${version}` : "an unversioned manifest"}; this release reads only version ${MANIFEST_VERSION} and will not adopt, rewrite or remove it.`,
          "Preserve work in its worktrees and finish the workspace with the release that created it or with Git directly."
        )
      );
    const manifest = yield* Schema.decodeUnknownEffect(ManifestSchema)(raw, {
      onExcessProperty: "error",
    }).pipe(
      Effect.mapError((error) => outpostError("invalid-state", `Invalid ${file}: ${error.message}`))
    );
    if (manifest.ticket !== ticket)
      return yield* Effect.fail(
        outpostError("invalid-state", `${file} records a different ticket.`)
      );
    return manifest;
  });
}

export function readManifest(home: string, ticket: string) {
  return Effect.gen(function* () {
    yield* validateTicket(ticket);
    const fs = yield* FileSystem.FileSystem;
    const file = yield* manifestPath(home, ticket);
    if (!(yield* fs.exists(file)))
      return yield* Effect.fail(
        outpostError("workspace-missing", `No workspace is recorded for ticket ${ticket}.`)
      );
    return yield* decodeManifest(yield* fs.readFileString(file), file, ticket);
  }).pipe(Effect.mapError(asOutpostError("invalid-state")));
}

export function writeManifest(home: string, manifest: Manifest) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const checked = yield* Schema.decodeUnknownEffect(ManifestSchema)(manifest, {
      onExcessProperty: "error",
    }).pipe(
      Effect.mapError((error) =>
        outpostError("invalid-state", `Refusing to write an invalid manifest: ${error.message}`)
      )
    );
    yield* fs.makeDirectory(yield* manifestsRoot(home), { recursive: true });
    yield* writeJsonFileAtomic(yield* manifestPath(home, manifest.ticket), checked);
  }).pipe(Effect.mapError(asOutpostError()));
}

export function deleteManifest(home: string, ticket: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.remove(yield* manifestPath(home, ticket), { force: true });
  }).pipe(Effect.mapError(asOutpostError()));
}

export type ManifestEntry =
  | { ticket: string; manifest: Manifest }
  | { ticket: string; error: { reason: string; message: string } };

/** Cheap listing: reads recorded manifests only and never runs Git. */
export function listManifests(home: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* manifestsRoot(home);
    if (!(yield* fs.exists(root))) return [] as ManifestEntry[];
    const names = (yield* fs.readDirectory(root))
      .filter((name) => name.endsWith(".json") && !name.startsWith("."))
      .sort();
    return yield* Effect.forEach(names, (name) => {
      const ticket = name.slice(0, -5);
      const file = path.join(root, name);
      return fs.readFileString(file).pipe(
        Effect.mapError(asOutpostError("invalid-state")),
        Effect.flatMap((text) => decodeManifest(text, file, ticket)),
        Effect.map((manifest): ManifestEntry => ({ ticket, manifest })),
        Effect.catch((error) =>
          Effect.succeed<ManifestEntry>({
            ticket,
            error: { reason: error.reason ?? "invalid-state", message: error.message },
          })
        )
      );
    });
  }).pipe(Effect.mapError(asOutpostError("invalid-state")));
}
