// @ts-check
import tseslint from "typescript-eslint";
import { defineConfig } from "eslint/config";
import globals from "globals";

export default defineConfig(
  ...tseslint.configs.recommended,
  {
    ignores: ["dist/", "node_modules/", "tests/"],
  },
  {
    files: ["src/**/*.ts", "examples/**/*.ts"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: {
        ...globals.node,
        ...globals.es2022,
      },
    },
    rules: {
      camelcase: ["error", { properties: "always", ignoreDestructuring: true, allow: ["thread_id"], }],
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-multi-spaces": "error",
      "no-unused-expressions": "error",
      "no-useless-call": "error",
      "no-void": "error",
      quotes: ["error", "single", { avoidEscape: true }],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-explicit-any": "off"
    },
  },
);

