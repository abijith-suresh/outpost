import { runNpm } from "./npm-command.mjs";

// The PR workflow checks the website in its own path-filtered job.
if (!(process.env.GITHUB_ACTIONS === "true" && process.env.GITHUB_WORKFLOW === "CI")) {
  runNpm(["run", "verify", "--workspace", "outpost-website"], { stdio: "inherit" });
}
