import { createEffect, onCleanup, onMount } from "solid-js";
import { session } from "../api.js";

/** Replaces the user's home folder with `~`. Windows homes compare case-insensitively. */
export function shortenHome(path: string, home: string | undefined) {
  if (!home) return path;
  const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(home);
  const normal = (value: string) => (windows ? value.replaceAll("\\", "/").toLowerCase() : value);
  const base = normal(home).replace(/\/+$/, "");
  const value = normal(path);
  if (value === base) return "~";
  return base && value.startsWith(`${base}/`) ? `~${path.slice(base.length)}` : path;
}

/**
 * A file path that never cuts a name in half. It shortens the home folder to `~` and, when space
 * runs out, drops whole folders from the left ("…/worktrees/TCK-1234"). The title holds the full path.
 */
export function Path(props: { path: string }) {
  let element!: HTMLSpanElement;
  const shown = () => shortenHome(props.path, session()?.userHome);

  function fit() {
    const full = shown();
    const separator = full.includes("/") || !full.includes("\\") ? "/" : "\\";
    // Each part keeps its trailing separator, so joining a suffix rebuilds the path exactly.
    const parts = full.split(/(?<=[\\/])/);
    element.classList.remove("wrap");
    element.textContent = full;
    if (element.scrollWidth <= element.clientWidth) return;
    for (let start = 1; start < parts.length; start++) {
      element.textContent = `…${separator}${parts.slice(start).join("")}`;
      if (element.scrollWidth <= element.clientWidth) return;
    }
    // Even the last name doesn't fit on one line: let it wrap rather than cut it.
    element.classList.add("wrap");
  }

  createEffect(fit);
  onMount(() => {
    const observer = new ResizeObserver(() => fit());
    // The parent too: an elided path is narrower than its space, so only the parent sees it grow.
    observer.observe(element);
    if (element.parentElement) observer.observe(element.parentElement);
    void document.fonts?.ready.then(() => element.isConnected && fit());
    onCleanup(() => observer.disconnect());
  });
  return <span ref={element} class="path mono" title={props.path} />;
}
