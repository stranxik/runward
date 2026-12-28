// ADR-0118 decision 3, held by a machine: a released analysis policy is never edited. The rule was prose until
// a change added a language to `runward-analysis/1` after 0.47.0 had shipped it (ADR-0134); this is the net.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ANALYSIS_POLICIES, DEFAULT_ANALYSIS_POLICY } from "../../dist/lib/analysis-policy.js";
import { analysisScope, analyzeDelivery } from "../../dist/lib/analyze.js";

/** SHA-256 of `JSON.stringify` of each policy a release carried, taken on the build of its tag. A release
 *  that ships a new policy adds its line; no line ever changes. */
const RELEASED = {
  "runward-analysis/1": "ffa9a96acf7c425b52b82dad59aa49eb2e7a848cf671123b83412f60c590dcea", // v0.47.0
};

test("a released policy keeps the bytes it was released with", () => {
  for (const [id, digest] of Object.entries(RELEASED)) {
    assert.equal(createHash("sha256").update(JSON.stringify(ANALYSIS_POLICIES[id])).digest("hex"), digest,
      `${id} was edited. A change to what a policy refuses is a new id beside it (ADR-0118 decision 3)`);
  }
  // The changelog of a release names the policy it ships: from then on, its digest is held here.
  const changelog = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "CHANGELOG.md"), "utf8");
  const releases = changelog.slice(changelog.search(/^## \d/m));
  for (const id of Object.keys(ANALYSIS_POLICIES)) {
    if (new RegExp(`${id}(?!\\d)`).test(releases)) assert.ok(id in RELEASED, `${id} is in a released section of CHANGELOG.md: add its digest to RELEASED`);
  }
  const unreleased = Object.keys(ANALYSIS_POLICIES).filter((id) => !(id in RELEASED));
  assert.ok(unreleased.every((id) => id === DEFAULT_ANALYSIS_POLICY), `only the current policy can await its release: ${unreleased}`);
});

function reading(pin, files) {
  const dir = mkdtempSync(join(tmpdir(), "rw-policy-"));
  try {
    const all = { "runward/scaffold-lock.json": JSON.stringify({ version: 1, analysis: pin, files: {} }), ...files };
    for (const [rel, text] of Object.entries(all)) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); }
    const mission = join(dir, "runward");
    const { files: counts, findings, hypotheses, notAnalyzed } = analyzeDelivery(mission);
    return { counts, findings, hypotheses, notAnalyzed, scope: analysisScope(mission) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const TERRITORY = ["# Territory", "", "| Pattern | Category | Effect | Why |", "|---|---|---|---|",
  "| `src/**` | `domain-core` | declare | the source declared for the test |", ""].join("\n");

test("the same tree with Rust files: runward-analysis/1 answers as 0.47.0 did, runward-analysis/2 judges them", () => {
  const files = {
    "runward/territory.md": TERRITORY,
    "Cargo.toml": "[workspace]\nmembers = []\n",
    "src/lib.rs": "use std::net::TcpListener;\npub fn f() { crate::gone::x(); }\n#[test]\nfn t() {}\n",
    "src/tool.py": "import os\n",
  };
  // Copied from the output of the v0.47.0 build on this tree.
  assert.deepEqual(reading("runward-analysis/1", files), {
    counts: { analysed: 0, tests: 0, core: 0, config: 1 }, findings: [], hypotheses: [],
    notAnalyzed: [
      { what: "Python source (the policy reads JavaScript and TypeScript)", files: 1, examples: ["src/tool.py"] },
      { what: "Rust source (the policy reads JavaScript and TypeScript)", files: 1, examples: ["src/lib.rs"] },
      { what: "domain-core files in a language the policy does not read: their boundary is not checked", files: 2, examples: ["src/lib.rs", "src/tool.py"] },
    ],
    scope: { files: ["Cargo.toml"], languages: ["Python", "Rust"] },
  });
  const now = reading("runward-analysis/2", files);
  assert.deepEqual(now.findings.map((f) => `${f.check} ${f.path}:${f.line}`), ["network src/lib.rs:1"]);
  assert.deepEqual(now.scope, { files: ["Cargo.toml", "src/lib.rs"], languages: ["Python"] });
  assert.ok(now.notAnalyzed.some((n) => n.what === "Python source (the policy reads JavaScript, TypeScript and Rust)"), JSON.stringify(now.notAnalyzed));
});

test("the TypeScript reading behind the plugin interface answers as 0.47.0 did, under both policies", () => {
  for (const pin of Object.keys(ANALYSIS_POLICIES)) {
    // A type-only import of a process or code-execution module runs nothing, and 0.47.0 says nothing of it.
    const types = reading(pin, { "runward/territory.md": TERRITORY, "src/a.ts": "import type { ChildProcess } from \"node:child_process\";\nimport type { Script } from \"vm\";\n" });
    assert.deepEqual(types.findings, [], `${pin}: ${JSON.stringify(types.findings)}`);
    // A declaration file that re-exports its own JavaScript file: the set is still settled.
    const cycle = reading(pin, { "runward/territory.md": TERRITORY, "src/a.js": "export const a = 1;\n", "src/a.d.ts": "export * from './b.js';\n", "src/b.js": "export * from './a.js';\n", "src/u.ts": "import { gone } from './a.d.ts';\n" });
    assert.deepEqual(cycle.findings.map((f) => `${f.check} ${f.path}:${f.line}`), ["import-not-exported src/u.ts:1"], pin);
  }
});
