import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores(["dist/", "coverage/", "node_modules/", "runs/", ".omega/"]),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    // A bare `.sort()` compares as strings, which SonarQube flags as a reliability bug; always pass a compare function.
    files: ["src/**/*.ts", "test/**/*.ts"],
    languageOptions: { parserOptions: { project: "./tsconfig.test.json", tsconfigRootDir: import.meta.dirname } },
    rules: { "@typescript-eslint/require-array-sort-compare": ["error", { ignoreStringArrays: false }] },
  },
);
