import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { createStore } from "solid-js/store";
import type { Repository } from "../../cli/src/protocol.js";
import { ApiError, errorMessage } from "./api.js";
import { BranchPicker } from "./branches.js";
import { notify } from "./feedback.js";
import { Icon } from "./icons.js";
import { useManager } from "./inventory.js";
import { remoteInfo } from "./remote.js";
import { createTagField, TagInput } from "./tags.js";
import { Dialog, DialogButton } from "./ui/dialog.js";
import { Field } from "./ui/field.js";
import { Path } from "./ui/path.js";

const optional = (value: string) => value.trim() || undefined;

type DialogProps = { onClose: () => void };

/** An absolute local path, on POSIX or Windows. */
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;

export function AddRepositoryDialog(props: DialogProps) {
  const { mutate } = useManager();
  const [source, setSource] = createSignal("");
  const [repoId, setRepoId] = createSignal("");
  /** Shown only when the clone path has several remotes; undefined until then. */
  const [remotes, setRemotes] = createSignal<string[]>();
  const [remoteName, setRemoteName] = createSignal("");
  const [baseBranch, setBaseBranch] = createSignal("");
  const [fieldError, setFieldError] = createSignal("");
  const tags = createTagField();

  const trimmed = () => source().trim();
  const valid = () => !!remoteInfo(trimmed()) || ABSOLUTE.test(trimmed());

  function sourceChanged(value: string) {
    setSource(value);
    setFieldError("");
    setRemotes(undefined);
    setRemoteName("");
  }

  function noticeRemotes(error: unknown) {
    if (!(error instanceof ApiError) || error.failure.reason !== "ambiguous-remote") return;
    const names = error.failure.remotes ?? [];
    setRemotes([...names]);
    if (names.includes("origin")) setRemoteName("origin");
    return true;
  }

  async function add(offline: boolean) {
    if (!tags.commit()) return document.getElementById("add-tags")?.focus();
    const control = [...source()].some(
      (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
    );
    const error = !trimmed() || control ? "Enter a remote URL or an absolute clone path." : "";
    setFieldError(error);
    if (error) return queueMicrotask(() => document.getElementById("source")?.focus());
    if (remotes() && !remoteName().trim()) return document.getElementById("add-remote")?.focus();
    const base = optional(baseBranch());
    try {
      const { action, repository } = await mutate(
        "repo add",
        {
          dryRun: false,
          source: trimmed(),
          id: optional(repoId()),
          remote: optional(remoteName()),
          base,
          tags: tags.tags(),
          ...(offline ? { offline } : {}),
        },
        offline ? "Adding…" : "Checking the remote…"
      );
      notify(
        action === "already-registered"
          ? `${repository.id} is already added.`
          : `Added ${repository.id}.`
      );
      props.onClose();
    } catch (error) {
      if (!noticeRemotes(error)) throw error;
      queueMicrotask(() => document.getElementById("add-remote")?.focus());
    }
  }

  return (
    <Dialog
      title="Add repository"
      confirm={["Add repository", "Adding…"]}
      onClose={props.onClose}
      onConfirm={() => add(false)}
      input={() => JSON.stringify([trimmed(), remoteName(), repoId(), baseBranch(), tags.tags()])}
      recover={(error) =>
        // Never automatic: the user chooses to skip the check.
        error.failure.reason === "fetch-failed"
          ? { label: "Add without checking", run: () => add(true) }
          : undefined
      }
    >
      <Field id="source" label="Remote URL or clone path" error={fieldError()}>
        {(aria) => (
          <input
            {...aria}
            autofocus
            spellcheck={false}
            autocomplete="off"
            value={source()}
            onInput={(e) => sourceChanged(e.currentTarget.value)}
          />
        )}
      </Field>
      <Show when={remotes()}>
        {(names) => (
          <Field id="add-remote" label="Remote">
            {(aria) => (
              <Show
                when={names().length}
                fallback={
                  <input
                    {...aria}
                    spellcheck={false}
                    value={remoteName()}
                    onInput={(e) => setRemoteName(e.currentTarget.value)}
                  />
                }
              >
                <select
                  {...aria}
                  value={remoteName()}
                  onChange={(e) => setRemoteName(e.currentTarget.value)}
                >
                  <option value="" disabled>
                    Choose a remote
                  </option>
                  <For each={names()}>{(name) => <option value={name}>{name}</option>}</For>
                </select>
              </Show>
            )}
          </Field>
        )}
      </Show>
      <Field id="repo-id" label="ID">
        {(aria) => (
          <input
            {...aria}
            value={repoId()}
            onInput={(e) => setRepoId(e.currentTarget.value)}
            placeholder={remoteInfo(trimmed())?.id}
            spellcheck={false}
            autocomplete="off"
          />
        )}
      </Field>
      <TagInput id="add-tags" label="Tags" field={tags} />
      <BranchPicker
        id="base"
        label="Base branch"
        value={baseBranch()}
        onChange={setBaseBranch}
        query={
          valid() && (!remotes() || remoteName().trim())
            ? { source: trimmed(), remote: optional(remoteName()) }
            : undefined
        }
        onFail={noticeRemotes}
      />
    </Dialog>
  );
}

type CreateField = "ticket" | "repositories" | "branch" | "submit";
type CreateIssue = {
  field: CreateField;
  message: string;
  /** The repository whose base is wrong. */
  repo?: string;
  /** A fetch failed, so creating from bases fetched earlier may work. */
  offline?: boolean;
  /** The full message, when the shown one is shortened. */
  detail?: string;
};

export function CreateWorkspaceDialog(
  props: DialogProps & { repos: readonly Repository[]; root: string }
) {
  const { mutate, pending } = useManager();
  const [ticket, setTicket] = createSignal("");
  const [selected, setSelected] = createSignal<string[]>([]);
  const [type, setType] = createSignal("feat");
  const [branch, setBranch] = createSignal("");
  /** What the user typed or chose as each repository's base. Empty uses its usual base. */
  const [bases, setBases] = createStore<Record<string, string>>({});
  /** The remote's default branch, learned in the background for repositories that never saw it. */
  const [heads, setHeads] = createStore<Record<string, string>>({});
  const [issue, setIssue] = createSignal<CreateIssue>();
  const controller = new AbortController();
  onCleanup(() => controller.abort());

  const tags = createMemo(() => [...new Set(props.repos.flatMap((r) => r.tags))].sort());
  const name = () => ticket().trim();
  const custom = () => type() === "other";
  const branchName = () => (custom() ? branch().trim() : `${type()}/${name()}`);
  const path = () => {
    const separator = props.root.startsWith("/") ? "/" : "\\";
    return props.root.replace(/[\\/]+$/, "") + separator + name();
  };
  /** The live remote default, once listed, is newer than the name saved when it was added. */
  const usualBase = (repo: Repository) => repo.baseBranch ?? heads[repo.id] ?? repo.defaultBranch;
  /** Every base the user chose for a selected repository, even one that matches its usual base. */
  const chosen = () =>
    Object.fromEntries(
      selected().flatMap((id) => {
        const base = bases[id]?.trim();
        return base ? [[id, base]] : [];
      })
    );
  const input = createMemo(() => ({
    ticket: name(),
    repos: selected(),
    tags: [],
    ...(custom() ? { branch: branchName() } : { type: type() }),
    bases: chosen(),
    dryRun: false,
  }));
  createEffect(on(input, () => setIssue(undefined)));

  function select(ids: string[], checked: boolean) {
    setSelected((old) =>
      checked ? [...new Set([...old, ...ids])] : old.filter((id) => !ids.includes(id))
    );
  }

  function invalid(problem: CreateIssue) {
    setIssue(problem);
    queueMicrotask(() => {
      const target = document.getElementById(
        problem.repo ? `create-base-${problem.repo}` : `create-${problem.field}`
      );
      const control =
        target?.querySelector<HTMLInputElement>("input:checked, input[type=checkbox]") ?? target;
      control?.focus();
      document.getElementById(`create-${problem.field}-error`)?.scrollIntoView({ block: "center" });
    });
  }

  function FieldError(props: { field: CreateField }) {
    return (
      <Show when={issue()?.field === props.field}>
        <p class="field-error" role="alert" id={`create-${props.field}-error`}>
          {issue()?.message}
        </p>
      </Show>
    );
  }

  function report(error: unknown, offline: boolean) {
    const message = errorMessage(error);
    if (error instanceof ApiError) {
      // Base errors name the repository: "The remote of api has no branch main."
      const words = message.split(/\s+/).map((word) => word.replace(/[.:,]$/, ""));
      const repo = selected().find((id) => words.includes(id));
      switch (error.failure.reason) {
        case "workspace-exists":
          return invalid({
            field: "ticket",
            message: "This ticket or folder already exists. Choose another ticket.",
          });
        case "repo-missing":
          return invalid({ field: "repositories", message });
        case "branch-exists":
          return invalid({
            field: "branch",
            message: "This branch already exists. Choose another branch name.",
          });
        case "base-missing":
          return invalid({ field: "repositories", message, repo });
        case "fetch-failed": {
          // "Couldn't reach the remote of api: <git's reason, with the URL>." The URL is long
          // and the repository is what matters.
          const what = message.split(": ")[0];
          return invalid({
            field: "submit",
            message: offline
              ? `${what}.`
              : `${what}. Check your connection and access, then try again.`,
            detail: message,
            offline: !offline,
          });
        }
        case "invalid-arguments":
          // The daemon validates names in order and returns no field identifier.
          if (message.startsWith("Ticket "))
            return invalid({ field: "ticket", message: `${message} ${error.failure.action}` });
          if (message.startsWith("Base branch "))
            return invalid({ field: "repositories", message: "Enter a valid Git branch name." });
          // "--type …" means the branch made from the type and ticket is invalid.
          if (message.startsWith("Branch ") || message.startsWith("--type "))
            return invalid({
              field: "branch",
              message: `${JSON.stringify(branchName())} isn't a valid Git branch name. ${
                custom() ? "Choose another branch name." : "Change the ticket."
              }`,
            });
      }
    }
    invalid({ field: "submit", message });
  }

  async function submit(offline: boolean) {
    if (!name()) return invalid({ field: "ticket", message: "Enter a ticket." });
    if (!selected().length)
      return invalid({ field: "repositories", message: "Select at least one repository." });
    if (!branchName()) return invalid({ field: "branch", message: "Enter a branch name." });
    setIssue(undefined);
    try {
      const result = await mutate(
        "create",
        { ...input(), offline },
        offline
          ? `Creating ${name()} from bases fetched earlier…`
          : `Fetching bases and creating ${name()}…`
      );
      notify(`Created ${result.ticket}.`);
      if (!controller.signal.aborted) props.onClose();
    } catch (error) {
      if (
        controller.signal.aborted ||
        (error instanceof DOMException && error.name === "AbortError")
      )
        throw error;
      report(error, offline);
    }
  }

  return (
    <Dialog
      title="Create workspace"
      confirm={["Create", "Creating…"]}
      onClose={props.onClose}
      onConfirm={() => submit(false)}
      submitDisabled={!props.repos.length}
    >
      <fieldset class="create-fields" disabled={!!pending()}>
        <Field
          id="create-ticket"
          label="Ticket"
          error={issue()?.field === "ticket" && issue()?.message}
        >
          {(aria) => (
            <input
              {...aria}
              autofocus
              spellcheck={false}
              autocomplete="off"
              value={ticket()}
              onInput={(e) => setTicket(e.currentTarget.value)}
            />
          )}
        </Field>
        <fieldset
          id="create-repositories"
          aria-describedby={
            issue()?.field === "repositories" ? "create-repositories-error" : undefined
          }
        >
          <legend>Repositories</legend>
          <Show when={tags().length}>
            <div class="create-tags">
              Select by tag
              <For each={tags()}>
                {(tag) => {
                  const ids = props.repos.filter((r) => r.tags.includes(tag)).map((r) => r.id);
                  const all = () => ids.every((id) => selected().includes(id));
                  return (
                    <button
                      type="button"
                      class="chip"
                      aria-pressed={all()}
                      onClick={() => select(ids, !all())}
                    >
                      {tag}
                    </button>
                  );
                }}
              </For>
            </div>
          </Show>
          <Show
            when={props.repos.length}
            fallback={<p>Add a repository in Repositories to create a workspace.</p>}
          >
            <div class="create-repos">
              <For each={props.repos}>
                {(repo) => (
                  <div class="create-repo">
                    <label class="check">
                      <input
                        type="checkbox"
                        checked={selected().includes(repo.id)}
                        onChange={(e) => select([repo.id], e.currentTarget.checked)}
                      />
                      {repo.id}
                    </label>
                    <Show when={selected().includes(repo.id)}>
                      <span class="create-base">
                        <span aria-hidden="true">from</span>
                        <BranchPicker
                          compact
                          id={`create-base-${repo.id}`}
                          label={`Base branch for ${repo.id}`}
                          value={bases[repo.id] ?? ""}
                          onChange={(value) => setBases(repo.id, value)}
                          placeholder={usualBase(repo) ?? "default branch"}
                          query={{ id: repo.id }}
                          onLoad={(listing) => listing.head && setHeads(repo.id, listing.head)}
                          error={issue()?.repo === repo.id}
                        />
                      </span>
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </Show>
          <FieldError field="repositories" />
        </fieldset>
        <fieldset
          aria-describedby={issue()?.field === "branch" ? "create-branch-error" : undefined}
        >
          <legend>Branch type</legend>
          <div class="segmented" id={custom() ? undefined : "create-branch"}>
            <For each={["feat", "fix", "chore", "other"]}>
              {(value) => (
                <label>
                  <input
                    type="radio"
                    name="branch-type"
                    value={value}
                    checked={type() === value}
                    onChange={() => setType(value)}
                  />
                  {value === "other" ? "other…" : value}
                </label>
              )}
            </For>
          </div>
          <Show when={custom()}>
            <label for="create-branch">Branch name</label>
            <input
              id="create-branch"
              spellcheck={false}
              value={branch()}
              onInput={(e) => setBranch(e.currentTarget.value)}
              aria-invalid={issue()?.field === "branch"}
              aria-describedby={issue()?.field === "branch" ? "create-branch-error" : undefined}
            />
          </Show>
          <FieldError field="branch" />
        </fieldset>
      </fieldset>
      <div id="create-submit" tabindex="-1">
        <Show when={issue()?.field === "submit" && issue()}>
          {(problem) => (
            <div class="notice problem" role="alert" id="create-submit-error">
              <Icon name="alert" />
              <p title={problem().detail}>{problem().message}</p>
              <Show when={problem().offline}>
                <div class="notice-actions">
                  {/* Never automatic: the user chooses to use what was fetched before. */}
                  <DialogButton size="sm" run={() => submit(true)}>
                    Create from bases fetched earlier
                  </DialogButton>
                </div>
              </Show>
            </div>
          )}
        </Show>
        <Show when={name() && branchName()}>
          <p class="create-summary">
            Creates <code>{branchName()}</code> in <Path path={path()} />
          </p>
        </Show>
      </div>
    </Dialog>
  );
}

export function EditRepositoryDialog(props: DialogProps & { repo: Repository }) {
  const { mutate } = useManager();
  const repo = props.repo;
  const [baseBranch, setBaseBranch] = createSignal(repo.baseBranch ?? "");
  /** The saved name of the remote's default branch, replaced by the live one once listed. */
  const [head, setHead] = createSignal(repo.defaultBranch);
  const tags = createTagField(repo.tags);

  const changes = createMemo(() => {
    const base = baseBranch().trim() || null;
    return {
      id: repo.id,
      base: base === (repo.baseBranch ?? null) ? undefined : base,
      addTags: tags.tags().filter((tag) => !repo.tags.includes(tag)),
      removeTags: repo.tags.filter((tag) => !tags.tags().includes(tag)),
    };
  });
  const unchanged = () => {
    const { base, addTags, removeTags } = changes();
    return base === undefined && !addTags.length && !removeTags.length;
  };
  async function confirm() {
    if (!tags.commit()) return document.getElementById("edit-tags")?.focus();
    if (unchanged()) return props.onClose();
    const input = changes();
    await mutate(
      "repo set",
      input,
      input.base ? `Checking ${input.base} on the remote…` : `Saving ${repo.id}…`
    );
    notify(`Updated ${repo.id}.`);
    props.onClose();
  }

  return (
    <Dialog
      title="Edit repository"
      confirm={["Save changes", "Saving…"]}
      subject={repo.id}
      submitDisabled={unchanged() && !tags.draft().trim()}
      input={() => JSON.stringify(changes())}
      onClose={props.onClose}
      onConfirm={confirm}
    >
      <BranchPicker
        id="edit-base"
        label="Base branch"
        value={baseBranch()}
        onChange={setBaseBranch}
        query={{ id: repo.id }}
        placeholder={head()}
        onLoad={(listing) => listing.head && setHead(listing.head)}
        follow
      />
      <TagInput id="edit-tags" label="Tags" field={tags} />
    </Dialog>
  );
}
