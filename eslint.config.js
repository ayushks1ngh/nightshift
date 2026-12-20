import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores(["dist/", "coverage/", "node_modules/", "runs/", ".omega/"]),
  js.configs.recommended,
  tseslint.configs.recommended,
);
