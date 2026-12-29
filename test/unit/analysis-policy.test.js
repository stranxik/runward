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
import { CORPUS, readCorpus } from "../../scripts/record-analysis-corpus.mjs";

const sha256 = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** What each policy a release carried was released with, taken on the build of its tag: the digest of its
 *  table, and that of its findings on the first trees of the corpus (`digestOf`), since the table says little of
 *  what the code reading under it refuses. A release that ships a new policy adds its line; no line ever changes. */
const RELEASED = {
  "runward-analysis/1": { table: "ffa9a96acf7c425b52b82dad59aa49eb2e7a848cf671123b83412f60c590dcea", trees: 475, findings: "bb4dd87a98e39bbf1e767e44fb43fcd2bca10c5cdefde35925a4542b59687385" }, // v0.47.0
  "runward-analysis/2": { table: "59f83ecf1037c2bbbe21b721af9d5f6352df80a3694b6c5935e52a87ba26d4ad", trees: 475, findings: "4a2bf88e7df3687d9b574a58eecdff4d5c811aaeba8cbbf0ee698f98e8bd95b4" }, // v0.48.0
};
const corpus = JSON.parse(readFileSync(CORPUS, "utf8"));
const digestOf = (id, trees) => sha256([corpus.trees.slice(0, trees).map((t) => Object.entries(t).map(([rel, text]) => [rel, corpus.texts[text]])), corpus.readings[id].slice(0, trees).map(([findings]) => findings)]);

test("a released policy keeps the bytes it was released with", () => {
  for (const [id, { table }] of Object.entries(RELEASED)) {
    assert.equal(sha256(ANALYSIS_POLICIES[id]), table,
      `${id} was edited. A change to what a policy refuses is a new id beside it (ADR-0118 decision 3)`);
  }
  // The changelog of a release names the policy it ships: from then on, its digest is held here.
  const changelog = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "CHANGELOG.md"), "utf8");
  const releases = changelog.slice(changelog.search(/^## \d/m));
  for (const id of Object.keys(ANALYSIS_POLICIES)) {
    if (new RegExp(`${id}(?!\\d)`).test(releases)) assert.ok(id in RELEASED, `${id} is in a released section of CHANGELOG.md: add its digests to RELEASED`);
  }
  const unreleased = Object.keys(ANALYSIS_POLICIES).filter((id) => !(id in RELEASED));
  assert.ok(unreleased.every((id) => id === DEFAULT_ANALYSIS_POLICY), `only the current policy can await its release: ${unreleased}`);
});

test("a released policy keeps the findings it was released with, and the current one moves only when it is recorded", () => {
  for (const [id, { trees, findings }] of Object.entries(RELEASED)) {
    assert.equal(digestOf(id, trees), findings, `the recorded trees or findings of ${id} were edited: a released policy is never recorded again, and a new tree goes at the end`);
  }
  assert.deepEqual(Object.keys(corpus.readings).sort(), Object.keys(ANALYSIS_POLICIES).sort());
  for (const [id, recorded] of Object.entries(corpus.readings)) {
    const now = readCorpus(corpus, id, analyzeDelivery);
    assert.equal(now.length, recorded.length, `${id}: node scripts/record-analysis-corpus.mjs`);
    const moved = now.flatMap(({ findings, disclosed }, k) => {
      const before = { findings: recorded[k][0], disclosed: recorded[k][1].map((n) => corpus.disclosures[n]) };
      return JSON.stringify(before) === JSON.stringify({ findings, disclosed }) ? [] : [{ tree: k, files: Object.keys(corpus.trees[k]), before, now: { findings, disclosed } }];
    });
    assert.equal(moved.length, 0, `${id} reads ${moved.length} recorded trees otherwise. ${id in RELEASED ? "It is released: a change to its findings is a new id (ADR-0134 decision 3)"
      : "If it is meant, run node scripts/record-analysis-corpus.mjs and read the diff"}: ${JSON.stringify(moved.slice(0, 2), null, 1)}`);
  }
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
