import { type JSX, Show, splitProps } from "solid-js";
import { Icon, type IconName } from "../icons.js";

type Native = Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "children">;
/** `danger-outline` is a destructive action with secondary weight, such as Remove on a page. */
export type ButtonVariant = "primary" | "secondary" | "danger" | "danger-outline" | "ghost";
export type ButtonSize = "md" | "sm";

/** A text button. `busy` adds a spinner; the caller passes the busy label as children. */
export function Button(
  props: Native & {
    variant?: ButtonVariant;
    size?: ButtonSize;
    busy?: boolean;
    children: JSX.Element;
  }
) {
  const [local, rest] = splitProps(props, ["variant", "size", "busy", "children", "type"]);
  return (
    <button
      type={local.type ?? "button"}
      {...rest}
      data-variant={local.variant ?? "secondary"}
      data-size={local.size ?? "md"}
      aria-busy={local.busy || undefined}
    >
      <Show when={local.busy}>
        <span class="spinner" aria-hidden="true" />
      </Show>
      {local.children}
    </button>
  );
}

/** An icon-only button. The label names it for assistive technology and shows as a tooltip. */
export function IconButton(
  props: Native & { icon: IconName; label: string; size?: ButtonSize; iconSize?: number }
) {
  const [local, rest] = splitProps(props, ["icon", "label", "size", "iconSize", "class", "title"]);
  return (
    <button
      type="button"
      {...rest}
      class={local.class ? `icon-button ${local.class}` : "icon-button"}
      data-size={local.size ?? "md"}
      aria-label={local.label}
      title={local.title ?? local.label}
    >
      <Icon name={local.icon} size={local.iconSize} />
    </button>
  );
}
