// A ceiling on cyclomatic complexity, for new code. The functions already above it when it was set are
// recorded in eslint-complexity-suppressions.json (ESLint's own bulk suppressions: a count per file), so
// nothing had to be refactored to turn it on. ESLint exits non-zero when a file gains one more function
// above the ceiling, and also when a recorded one is gone and its entry was not pruned
// (`npm run lint:complexity -- --prune-suppressions`), so the list can only shrink.
//
// What it does NOT see: a recorded function that grows further. The count is per file, not per value.
//
// 50, measured with ESLint on 2026-12-22 at 3ec1de3: 15 of 1,646 functions are above it.
//
// A separate config, like eslint.security.config.js: reports/eslint.json is evidence for the
// architecture boundary, and the line numbers of suppressed findings would change it on every edit.
import tsParser from "@typescript-eslint/parser";

export const COMPLEXITY_CEILING = 50;

export default [
  {
    files: ["src/**/*.ts"],
    languageOptions: { parser: tsParser, ecmaVersion: 2023, sourceType: "module" },
    // The directives in src/ address the rules of eslint.config.js, which this config does not run.
    linterOptions: { reportUnusedDisableDirectives: "off" },
    rules: { complexity: ["error", COMPLEXITY_CEILING] },
  },
];
