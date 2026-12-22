import type { JSX } from "solid-js";

export type Tone = "neutral" | "ok" | "warn" | "danger";

export function Badge(props: { tone?: Tone; title?: string; children: JSX.Element }) {
  return (
    <span class="badge" data-tone={props.tone ?? "neutral"} title={props.title}>
      {props.children}
    </span>
  );
}
