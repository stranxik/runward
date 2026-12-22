// Architecture test: the core depends on nothing outside the core. Every
// relative import of a file under src/core must resolve inside src/core, type
// imports included: a type borrowed from the infrastructure already makes the
// contract belong to the wrong side.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const CORE = fileURLToPath(new URL("../src/core", import.meta.url));

// `from "x"`, `import "x"` and `import("x")`.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g;

test("core: no import leaves src/core", () => {
  const files = readdirSync(CORE, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts"))
    .map((f) => resolve(CORE, f));
  assert.ok(files.length > 0, "no core file found: the test would prove nothing");

  const leaks: string[] = [];
  let relativeImports = 0;
  for (const file of files) {
    for (const [, specifier] of readFileSync(file, "utf8").matchAll(SPECIFIER)) {
      if (!specifier?.startsWith(".")) continue;
      relativeImports += 1;
      if (!resolve(dirname(file), specifier).startsWith(CORE + sep)) {
        leaks.push(`${relative(CORE, file)} -> ${specifier}`);
      }
    }
  }
  assert.ok(relativeImports > 0, "no relative import read: the test would prove nothing");
  assert.deepEqual(leaks, []);
});
