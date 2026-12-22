// Mirror the CLI's remote path and id rules. Only the daemon can discover a clone's remote.
function stripGit(path: string) {
  return path.replace(/\/+$/, "").replace(/\.git$/, "");
}

function decode(path: string) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export function remoteInfo(source: string) {
  const value = source.trim();
  if (!value || /[?#\s]/.test(value) || /^[a-z]:[\\/]/i.test(value)) return;
  let path: string;
  let label: string;
  let file = false;
  if (/^(https?|ssh|git|file):\/\//i.test(value)) {
    if (!URL.canParse(value)) return;
    const url = new URL(value);
    // Never expose embedded HTTP credentials, passwords or query tokens, even in titles.
    if (url.password || (url.username && /^https?:$/.test(url.protocol))) return;
    file = url.protocol === "file:";
    path = file ? stripGit(url.pathname) : url.pathname;
    // A file remote shows its full local path; the Path component shortens it for display.
    label = file
      ? decode(url.pathname).replace(/^\/(?=[a-z]:)/i, "")
      : `${url.host}${stripGit(path)}`;
  } else {
    const scp = /^(?:[^@/:]+@)?(\[[^\]]+\]|[^@/:]+):(.+)$/.exec(value);
    if (!scp || /^:|^[^/]*@/.test(scp[2]) || scp[2].startsWith("//")) return;
    path = scp[2];
    label = `${scp[1]}:${stripGit(path)}`;
  }
  const id = stripGit(path).split("/").filter(Boolean).at(-1)?.toLowerCase();
  return { id, label, file, url: value };
}
