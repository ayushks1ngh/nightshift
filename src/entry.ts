import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** True when `entry` (usually process.argv[1]) is the file of the module at `moduleUrl`. */
export function isEntryPoint(entry: string | undefined, moduleUrl: string): boolean {
  if (entry === undefined) {
    return false;
  }
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}
