import type { JSX } from "solid-js";

/** A page title with its primary action on the same row. */
export function PageHeader(props: { title: string; children?: JSX.Element }) {
  return (
    <div class="page-header">
      <h1>{props.title}</h1>
      {props.children}
    </div>
  );
}

/** What a list shows when it has nothing in it: one sentence and the action that fills it. */
export function EmptyState(props: { text: string; children?: JSX.Element }) {
  return (
    <div class="empty-state">
      <p role="status">{props.text}</p>
      {props.children}
    </div>
  );
}
