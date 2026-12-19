import { createMemo, createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import type { Repository } from "../../cli/src/protocol.js";
import { ApiError, errorMessage } from "./api.js";
import { BranchPicker } from "./branches.js";
import { notify, type Problem, ProblemNotice, Progress, setPageProblem } from "./feedback.js";
import { useManager } from "./inventory.js";
import { createTagField, TagInput } from "./tags.js";

type DialogKind = "add" | "create" | "edit" | "unregister" | "clear" | "stop";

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

type DialogProps = { onClose: () => void };

export function Dialog(
  props: DialogProps & {
    kind: DialogKind;
    subject?: string;
    submitDisabled?: boolean;
    onConfirm: () => Promise<string | void>;
    children: JSX.Element;
  }
) {
  const { pending } = useManager();
  const chrome = DIALOGS[props.kind];
  const [problem, setProblem] = createSignal<Problem>();
  const [submitting, setSubmitting] = createSignal(false);
  let dialog!: HTMLDialogElement;
  const trigger = document.activeElement;
  onMount(() => dialog.showModal());
  onCleanup(() => {
    dialog.close();
    queueMicrotask(() => {
      if (trigger instanceof HTMLElement && trigger.isConnected && !trigger.matches(":disabled"))
        trigger.focus();
      else document.querySelector("main")?.focus();
    });
  });

  async function confirm() {
    setProblem(undefined);
    setPageProblem(undefined);
    setSubmitting(true);
    try {
      const message = await props.onConfirm();
      if (message) {
        notify(message);
        if (dialog.open) props.onClose();
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        notify("Cancelled.");
        return;
      }
      const text = errorMessage(error);
      if (!dialog.open) return setPageProblem({ text });
      const reason = error instanceof ApiError && error.failure.reason;
      const action =
        reason === "fetch-failed"
          ? { label: "Retry", run: confirm }
          : reason === "base-missing"
            ? {
                label: "Choose another branch",
                run: () => dialog.querySelector<HTMLInputElement>('[role="combobox"]')?.focus(),
              }
            : undefined;
      setProblem({ text, action });
      dialog.scrollTop = 0;
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <dialog aria-labelledby="action-title" ref={dialog} onCancel={props.onClose}>
      <h2 id="action-title">{chrome.title}</h2>
      <Show when={props.subject}>
        <p class="dialog-subject">{props.subject}</p>
      </Show>
      <ProblemNotice problem={problem()} />
      {props.children}
      <Show when={submitting()}>
        <Progress />
      </Show>
      <div class="dialog-actions">
        <button type="button" onClick={props.onClose}>
          {submitting() ? "Close" : "Cancel"}
        </button>
        <button
          type="button"
          class="primary"
          classList={{ danger: !!chrome.danger }}
          aria-busy={submitting()}
          disabled={!!pending() || submitting() || props.submitDisabled}
          onClick={confirm}
        >
          <Show when={submitting()}>
            <span class="spinner" aria-hidden="true" />
          </Show>
          {chrome.confirm[submitting() ? 1 : 0]}
        </button>
      </div>
    </dialog>
  );
}

export function AddRepositoryDialog(props: DialogProps) {
  const { mutate } = useManager();
  const [source, setSource] = createSignal("");
  const [repoId, setRepoId] = createSignal("");
  const [remoteName, setRemoteName] = createSignal("");
  const [baseBranch, setBaseBranch] = createSignal("");
  const [fieldError, setFieldError] = createSignal("");
  const tags = createTagField();

  const confirm = async () => {
    if (!tags.commit()) return document.getElementById("add-tags")?.focus();
    const control = [...source()].some(
      (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
    );
    const error =
      !source().trim() || control ? "Enter a remote URL or an absolute clone path." : "";
    setFieldError(error);
    if (error) return queueMicrotask(() => document.getElementById("source")?.focus());
    const base = optional(baseBranch());
    const { action, repository } = await mutate(
      "repo add",
      {
        dryRun: false,
        source: source().trim(),
        id: optional(repoId()),
        remote: optional(remoteName()),
        base,
        tags: tags.tags(),
      },
      base ? `Checking ${base} on the remote and adding the repository…` : "Adding repository…"
    );
    return action === "already-registered"
      ? `${repository.id} is already registered.`
      : `Registered ${repository.id}.`;
  };

  return (
    <Dialog kind="add" onClose={props.onClose} onConfirm={confirm}>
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
        query={
          source().trim() ? { source: source().trim(), remote: optional(remoteName()) } : undefined
        }
        hint="New workspaces start from this branch. Leave it on the remote default to follow the remote HEAD. A single workspace can still use another base."
      />
      <TagInput id="add-tags" label="Tags (optional)" field={tags} />
    </Dialog>
  );
}

export function CreateWorkspaceDialog(
  props: DialogProps & { repos: readonly Repository[]; root: string }
) {
  const { mutate } = useManager();
  const [issue, setIssue] = createSignal("");
  const [ticket, setTicket] = createSignal("");
  const [type, setType] = createSignal("feat");
  const [branch, setBranch] = createSignal("");
  const [base, setBase] = createSignal("");
  const [offline, setOffline] = createSignal(false);
  const [selectedRepos, setSelectedRepos] = createSignal<string[]>([]);
  const tags = createTagField();

  const matches = createMemo(() =>
    props.repos
      .filter(
        (r) =>
          (!selectedRepos().length || selectedRepos().includes(r.id)) &&
          tags.tags().every((t) => r.tags.includes(t))
      )
      .map((r) => r.id)
  );

  const confirm = async () => {
    if (!tags.commit()) return document.getElementById("create-tags")?.focus();
    const name = ticket().trim();
    const exactBranch = optional(branch());
    let error = "";
    if (!name) error = "Enter a ticket.";
    else if (!optional(type()) && !exactBranch) error = "Enter a branch type or an exact branch.";
    else if (!selectedRepos().length && !tags.tags().length)
      error = "Select repositories or enter tags.";
    else if (!matches().length) error = "No repositories match the selection and tags.";
    setIssue(error);
    if (error) return;

    const creating = mutate(
      "create",
      {
        ticket: name,
        repos: matches(),
        tags: [],
        ...(exactBranch ? { branch: exactBranch } : { type: optional(type()) }),
        base: optional(base()),
        offline: offline(),
        dryRun: false,
      },
      offline()
        ? `Creating ${name} from bases fetched earlier…`
        : `Creating ${name}: fetching the latest bases and adding worktrees…`
    );
    props.onClose();
    const result = await creating;
    const count = result.members.length;
    return `Created ${result.ticket} on ${result.branch} with ${count} ${count === 1 ? "repository" : "repositories"}.`;
  };

  return (
    <Dialog kind="create" onClose={props.onClose} onConfirm={confirm}>
      <p>
        Worktrees and guidance will be created under {props.root}. Creating fetches the latest base
        from each remote unless offline is selected.
      </p>
      <ProblemNotice problem={issue() ? { text: issue() } : undefined} />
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
                checked={selectedRepos().includes(r.id)}
                onChange={(e) =>
                  setSelectedRepos((old) =>
                    e.currentTarget.checked ? [...old, r.id] : old.filter((h) => h !== r.id)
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
      <Show when={tags.tags().length}>
        <p class="hint" role="status">
          Selected repositories: {matches().join(", ") || "none"}
        </p>
      </Show>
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
    </Dialog>
  );
}

export function EditRepositoryDialog(props: DialogProps & { repo: Repository }) {
  const { mutate } = useManager();
  const repo = props.repo;
  const [baseBranch, setBaseBranch] = createSignal(repo.baseBranch ?? "");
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
      input.base
        ? `Checking ${input.base} on the remote and saving ${repo.id}…`
        : `Saving changes to ${repo.id}…`
    );
    return `Updated ${repo.id} for future workspaces.`;
  }

  return (
    <Dialog
      kind="edit"
      subject={repo.id}
      submitDisabled={unchanged() && !tags.draft().trim()}
      onClose={props.onClose}
      onConfirm={confirm}
    >
      <p>Changes apply to future workspaces. Existing workspaces keep their bases.</p>
      <BranchPicker
        id="edit-base"
        label="Default base branch"
        value={baseBranch()}
        onChange={setBaseBranch}
        query={{ id: repo.id }}
        saved={repo.baseBranch}
        hint="Choose “Use remote default” to follow the remote HEAD. A new base is checked on the remote when you save; tag changes never contact it."
      />
      <TagInput id="edit-tags" label="Tags" field={tags} />
    </Dialog>
  );
}
