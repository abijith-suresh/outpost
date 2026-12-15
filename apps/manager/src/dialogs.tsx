import { createSignal, For, type JSX, Show } from "solid-js";
import type { OperationInput, Repository } from "./api";
import { BranchPicker, type BranchTarget } from "./branches";
import { type Problem, ProblemNotice } from "./feedback";
import { createTagField, TagInput } from "./tags";

export type DialogKind = "add" | "create" | "edit" | "unregister" | "clear" | "stop";

/** Dialog chrome per kind: title, confirm text (idle, then while running), danger styling. */
const DIALOGS: Record<
  DialogKind,
  { title: string; confirm: readonly [string, string]; danger?: boolean }
> = {
  add: { title: "Add repository", confirm: ["Add repository", "Adding…"] },
  create: { title: "Create workspace", confirm: ["Create workspace", "Creating…"] },
  edit: { title: "Edit repository", confirm: ["Save changes", "Saving…"] },
  unregister: {
    title: "Unregister repository",
    confirm: ["Unregister", "Unregistering…"],
    danger: true,
  },
  clear: { title: "Remove guidance", confirm: ["Remove guidance", "Removing…"], danger: true },
  stop: { title: "Stop the manager", confirm: ["Stop manager", "Stop manager"], danger: true },
};

const optional = (value: string) => value.trim() || undefined;

/**
 * The shared dialog frame. Each action dialog mounts this only while open, so the
 * dialog's own form state starts fresh without any reset plumbing in the shell.
 */
export function InfoDialog(props: {
  kind: DialogKind;
  busy: boolean;
  subject?: string;
  error?: Omit<Problem, "place">;
  progress?: string;
  submitDisabled?: boolean;
  onClose: () => void;
  onConfirm: () => void;
  children: JSX.Element;
}) {
  const chrome = DIALOGS[props.kind];
  const busyActive = () => props.busy && props.kind !== "stop";
  return (
    <dialog
      aria-labelledby="action-title"
      ref={(element) =>
        queueMicrotask(() => {
          if (element.isConnected && !element.open) element.showModal();
        })
      }
      onCancel={props.onClose}
      onClose={props.onClose}
    >
      <h2 id="action-title">{chrome.title}</h2>
      <Show when={props.subject}>
        <p class="dialog-subject">{props.subject}</p>
      </Show>
      <Show when={props.error}>{(error) => <ProblemNotice problem={error()} />}</Show>
      {props.children}
      <Show when={props.progress}>
        <p class="progress inline" role="status">
          <span class="spinner" aria-hidden="true" />
          {props.progress}
        </p>
      </Show>
      <div class="dialog-actions">
        <button type="button" onClick={props.onClose}>
          {busyActive() ? "Close" : "Cancel"}
        </button>
        <button
          type="button"
          class="primary"
          classList={{ danger: !!chrome.danger }}
          aria-busy={busyActive()}
          disabled={props.busy || props.submitDisabled}
          onClick={props.onConfirm}
        >
          <Show when={busyActive()}>
            <span class="spinner" aria-hidden="true" />
          </Show>
          {chrome.confirm[busyActive() ? 1 : 0]}
        </button>
      </div>
    </dialog>
  );
}

type DialogProps = {
  busy: boolean;
  error?: Omit<Problem, "place">;
  progress?: string;
  onClose: () => void;
  onSubmit: (input: OperationInput) => void;
};

export function AddRepositoryDialog(props: DialogProps) {
  const [source, setSource] = createSignal("");
  const [repoId, setRepoId] = createSignal("");
  const [remoteName, setRemoteName] = createSignal("");
  const [baseBranch, setBaseBranch] = createSignal("");
  const [fieldError, setFieldError] = createSignal("");
  const tags = createTagField();

  // The picker lists branches of the remote typed so far, once a source is entered.
  const branchTarget = (): BranchTarget => {
    const typed = source().trim();
    const remote = remoteName().trim();
    if (!typed) return { key: "", reason: "Enter the remote URL or clone path first." };
    return {
      key: `source:${typed}\n${remote}`,
      query: { source: typed, ...(remote ? { remote } : {}) },
    };
  };

  const confirm = () => {
    if (!tags.commit()) return document.getElementById("add-tags")?.focus();
    const control = [...source()].some(
      (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
    );
    const error =
      !source().trim() || control ? "Enter a remote URL or an absolute clone path." : "";
    setFieldError(error);
    if (error) return queueMicrotask(() => document.getElementById("source")?.focus());
    props.onSubmit({
      kind: "add-repository",
      source: source().trim(),
      id: optional(repoId()),
      remote: optional(remoteName()),
      base: optional(baseBranch()),
      tags: tags.tags(),
    });
  };

  return (
    <InfoDialog
      kind="add"
      busy={props.busy}
      error={props.error}
      progress={props.progress}
      onClose={props.onClose}
      onConfirm={confirm}
    >
      <p>
        Records the remote only. Nothing is cloned or fetched until a workspace uses it. A clone
        path is read once for its remote URL and is not changed. A default base is checked once on
        the remote before it is saved.
      </p>
      <label for="source">Remote URL or clone path</label>
      <input
        id="source"
        spellcheck={false}
        aria-invalid={!!fieldError()}
        aria-describedby={fieldError() ? "source-error" : undefined}
        value={source()}
        onInput={(e) => setSource(e.currentTarget.value)}
      />
      <Show when={fieldError()}>
        <p id="source-error" class="field-error" role="alert">
          {fieldError()}
        </p>
      </Show>
      <label for="repo-id">Repository id (optional)</label>
      <input
        id="repo-id"
        spellcheck={false}
        value={repoId()}
        onInput={(e) => setRepoId(e.currentTarget.value)}
      />
      <label for="remote">Remote name (optional)</label>
      <input
        id="remote"
        aria-describedby="remote-hint"
        spellcheck={false}
        value={remoteName()}
        onInput={(e) => setRemoteName(e.currentTarget.value)}
      />
      <p id="remote-hint" class="hint">
        Only needed when a clone path has more than one remote.
      </p>
      <BranchPicker
        id="base"
        label="Default base branch (optional)"
        value={baseBranch()}
        onChange={setBaseBranch}
        target={branchTarget()}
        hint="New workspaces start from this branch. Leave it on the remote default to follow the remote HEAD. A single workspace can still use another base."
      />
      <TagInput id="add-tags" label="Tags (optional)" field={tags} />
    </InfoDialog>
  );
}

export function CreateWorkspaceDialog(
  props: DialogProps & { repos: Repository[]; root: string; onError: (text: string) => void }
) {
  const [ticket, setTicket] = createSignal("");
  const [type, setType] = createSignal("feat");
  const [branch, setBranch] = createSignal("");
  const [base, setBase] = createSignal("");
  const [offline, setOffline] = createSignal(false);
  const [selectedRepos, setSelectedRepos] = createSignal<string[]>([]);
  const tags = createTagField();

  const confirm = () => {
    if (!tags.commit()) return document.getElementById("create-tags")?.focus();
    const selection = { handles: selectedRepos(), tags: tags.tags() };
    const matches = props.repos.filter(
      (r) =>
        (selection.handles.length === 0 || selection.handles.includes(r.handle)) &&
        selection.tags.every((t) => r.tags.includes(t))
    );
    let issue = "";
    if (!ticket().trim()) issue = "Enter a ticket.";
    else if (!optional(type()) && !optional(branch()))
      issue = "Enter a branch type or an exact branch.";
    else if (!selection.handles.length && !selection.tags.length)
      issue = "Select repositories or enter tags.";
    else if (!matches.length) issue = "No repositories match the selection and tags.";
    if (issue) return props.onError(issue);
    const exactBranch = optional(branch());
    props.onSubmit({
      kind: "create-workspace",
      ticket: ticket().trim(),
      selection,
      ...(exactBranch ? { branch: exactBranch } : { type: optional(type()) }),
      base: optional(base()),
      offline: offline(),
    });
  };

  return (
    <InfoDialog
      kind="create"
      busy={props.busy}
      error={props.error}
      progress={props.progress}
      onClose={props.onClose}
      onConfirm={confirm}
    >
      <p>
        Worktrees and guidance will be created under {props.root}. Creating fetches the latest base
        from each remote unless offline is selected.
      </p>
      <label for="create-ticket">Ticket</label>
      <input
        id="create-ticket"
        spellcheck={false}
        value={ticket()}
        onInput={(e) => setTicket(e.currentTarget.value)}
      />
      <label for="create-type">Branch type</label>
      <input
        id="create-type"
        spellcheck={false}
        value={type()}
        onInput={(e) => setType(e.currentTarget.value)}
      />
      <fieldset class="create-repos">
        <legend>Repositories</legend>
        <For each={props.repos}>
          {(r) => (
            <label>
              <input
                type="checkbox"
                checked={selectedRepos().includes(r.handle)}
                onChange={(e) =>
                  setSelectedRepos((old) =>
                    e.currentTarget.checked ? [...old, r.handle] : old.filter((h) => h !== r.handle)
                  )
                }
              />{" "}
              {r.id}
            </label>
          )}
        </For>
      </fieldset>
      <TagInput
        id="create-tags"
        label="Require tags (optional)"
        field={tags}
        hint="Only repositories with every tag listed here are used. Press Enter or comma to add a tag."
      />
      <details>
        <summary>Base and branch options</summary>
        <label for="create-branch">Exact branch (optional, replaces the branch type)</label>
        <input
          id="create-branch"
          spellcheck={false}
          value={branch()}
          onInput={(e) => setBranch(e.currentTarget.value)}
        />
        <label for="create-base">Base branch (optional)</label>
        <input
          id="create-base"
          spellcheck={false}
          value={base()}
          onInput={(e) => setBase(e.currentTarget.value)}
        />
        <p>
          Without a base, each repository uses its default base or the remote HEAD. A base here
          applies to this workspace only, for example master for a hotfix.
        </p>
        <label class="check">
          <input
            type="checkbox"
            checked={offline()}
            onChange={(e) => setOffline(e.currentTarget.checked)}
          />{" "}
          Offline: start from bases fetched earlier
        </label>
      </details>
    </InfoDialog>
  );
}

export function EditRepositoryDialog(props: DialogProps & { repo: Repository }) {
  const [baseBranch, setBaseBranch] = createSignal(props.repo.baseBranch ?? "");
  const tags = createTagField(props.repo.tags);

  // Only real changes are sent: never a base that was left alone.
  const changes = () => {
    const old = props.repo.tags;
    const next = tags.tags();
    const base = baseBranch().trim();
    const baseChanged = base !== (props.repo.baseBranch ?? "");
    return {
      baseChanged,
      base,
      add: next.filter((t) => !old.includes(t)),
      remove: old.filter((t) => !next.includes(t)),
    };
  };
  const hasChanges = () => {
    const change = changes();
    return (
      change.baseChanged ||
      change.add.length > 0 ||
      change.remove.length > 0 ||
      tags.draft().trim() !== ""
    );
  };

  const confirm = () => {
    if (!tags.commit()) return document.getElementById("edit-tags")?.focus();
    const change = changes();
    if (!change.baseChanged && !change.add.length && !change.remove.length) return props.onClose();
    props.onSubmit({
      kind: "set-repository",
      handle: props.repo.handle,
      ...(change.baseChanged && change.base ? { base: change.base } : {}),
      clearBase: change.baseChanged && !change.base,
      add: change.add,
      remove: change.remove,
    });
  };

  return (
    <InfoDialog
      kind="edit"
      busy={props.busy}
      subject={props.repo.id}
      error={props.error}
      progress={props.progress}
      submitDisabled={!hasChanges()}
      onClose={props.onClose}
      onConfirm={confirm}
    >
      <p>Changes apply to future workspaces. Existing workspaces keep their bases.</p>
      <BranchPicker
        id="edit-base"
        label="Default base branch"
        value={baseBranch()}
        onChange={setBaseBranch}
        target={{ key: `repo:${props.repo.handle}`, query: { handle: props.repo.handle } }}
        saved={props.repo.baseBranch ?? null}
        hint="Choose “Use remote default” to follow the remote HEAD. A new base is checked on the remote when you save; tag changes never contact it."
      />
      <TagInput id="edit-tags" label="Tags" field={tags} />
    </InfoDialog>
  );
}
