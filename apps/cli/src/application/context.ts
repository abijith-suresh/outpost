import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

export class ApplicationInvocation extends Context.Service<
  ApplicationInvocation,
  {
    home: string;
    environment: Readonly<NodeJS.ProcessEnv>;
  }
>()("outpost/ApplicationInvocation") {}

export const invocation = Effect.serviceOption(ApplicationInvocation);
export const invocationCwd = Effect.map(invocation, (context) =>
  Option.isSome(context) ? context.value.home : process.cwd()
);
