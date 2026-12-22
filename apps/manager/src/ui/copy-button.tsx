import { createSignal, onCleanup } from "solid-js";
import { announce, notify } from "../feedback.js";
import { IconButton } from "./button.js";

/** The one copy control: a copy icon that turns into a check once the value is copied. */
export function CopyButton(props: { value: string; label: string; size?: "md" | "sm" }) {
  const [copied, setCopied] = createSignal(false);
  let timer: number | undefined;
  onCleanup(() => clearTimeout(timer));
  async function copy() {
    try {
      await navigator.clipboard.writeText(props.value);
      setCopied(true);
      announce("Copied");
      clearTimeout(timer);
      timer = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      notify("Couldn't copy. Select the text and copy it.");
    }
  }
  return (
    <IconButton
      icon={copied() ? "check" : "copy"}
      label={props.label}
      size={props.size ?? "sm"}
      class="copy-button"
      data-copied={copied() || undefined}
      onClick={copy}
    />
  );
}
