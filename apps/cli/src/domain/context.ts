import * as Context from "effect/Context";

export class ApplicationInvocation extends Context.Service<
  ApplicationInvocation,
  {
    home: string;
    environment: Readonly<NodeJS.ProcessEnv>;
  }
>()("outpost/ApplicationInvocation") {}
