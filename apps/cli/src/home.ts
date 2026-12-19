import { join, resolve } from "node:path";

export function selectedHome() {
  const { OUTPOST_HOME, HOME, USERPROFILE } = process.env;
  return resolve(OUTPOST_HOME || join(HOME ?? USERPROFILE ?? process.cwd(), ".outpost"));
}
