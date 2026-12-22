import { type JSX, Show } from "solid-js";

/** Attributes a control spreads to join its label, description and error. */
export type FieldAria = {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  "aria-labelledby"?: string;
};

function aria(props: {
  id: string;
  described: () => Array<string | false | undefined>;
  invalid: () => boolean;
  labelledBy?: () => string | undefined;
}): FieldAria {
  return {
    get id() {
      return props.id;
    },
    get "aria-describedby"() {
      return props.described().filter(Boolean).join(" ") || undefined;
    },
    get "aria-invalid"() {
      return props.invalid() || undefined;
    },
    get "aria-labelledby"() {
      return props.labelledBy?.();
    },
  };
}

function FieldError(props: { id: string; error?: string | false }) {
  return (
    <Show when={props.error}>
      <p id={`${props.id}-error`} class="field-error" role="alert">
        {props.error}
      </p>
    </Show>
  );
}

/** A labelled control with an optional error, linked with aria-describedby. */
export function Field(props: {
  id: string;
  label: string;
  error?: string | false;
  children: (aria: FieldAria) => JSX.Element;
}) {
  const control = aria({
    get id() {
      return props.id;
    },
    described: () => [props.error && `${props.id}-error`],
    invalid: () => !!props.error,
  });
  return (
    <div class="field">
      <label for={props.id}>{props.label}</label>
      {props.children(control)}
      <FieldError id={props.id} error={props.error} />
    </div>
  );
}

/** A settings row: name and one-line purpose on the left, the control on the right. */
export function SettingRow(props: {
  id: string;
  label: string;
  purpose?: string;
  error?: string | false;
  /** For a group of controls (a radio group): the name labels the group instead of one input. */
  group?: boolean;
  children: (aria: FieldAria) => JSX.Element;
}) {
  const control = aria({
    get id() {
      return props.id;
    },
    described: () => [props.purpose && `${props.id}-purpose`, props.error && `${props.id}-error`],
    invalid: () => !!props.error,
    labelledBy: () => (props.group ? `${props.id}-label` : undefined),
  });
  return (
    <div class="setting-row">
      <div class="setting-text">
        <Show
          when={props.group}
          fallback={
            <label class="setting-name" for={props.id}>
              {props.label}
            </label>
          }
        >
          <span class="setting-name" id={`${props.id}-label`}>
            {props.label}
          </span>
        </Show>
        <Show when={props.purpose}>
          <p class="setting-purpose" id={`${props.id}-purpose`}>
            {props.purpose}
          </p>
        </Show>
      </div>
      <div class="setting-control">
        {props.children(control)}
        <FieldError id={props.id} error={props.error} />
      </div>
    </div>
  );
}
