// The `git bisect run` script's body: judges the commit checked out in the bisect worktree and exits
// 0 (good), 1 (bad) or 125 (skip). Run by the script `locate` writes, with one argument: a JSON file
// holding `CommitTestArgs`.
import { isEntryPoint } from "../entry.js";
import { bisectStep } from "./locator.js";

if (isEntryPoint(process.argv[1], import.meta.url)) {
  process.exit(await bisectStep(process.argv[2] ?? "", (text) => process.stdout.write(text)));
}
