// ADR-0133: the Rust language plugin, the first non-JavaScript inhabitant of the language-neutral
// analyzer seam. A Rust domain-core is read, not disclosed: its imports feed the linkage and boundary
// families, its `pub` items feed the symbol family, its `#[test]` cases feed the test census. What the
// reader does not settle (`#[cfg(…)]` feature-gated items) stays disclosed, never silently read. A
// language no plugin covers still reads the fallback line and meets mechanical, unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeDelivery } from "../../dist/lib/analyze.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "dist", "cli.js");
const env = { ...process.env, NO_COLOR: "1", RUNWARD_YES: "1" };

// A synthetic mission, as the false-reds bench reads one: a lock pinning the policy, and the files.
function delivery(files) {
  const dir = mkdtempSync(join(tmpdir(), "rw-analyze-rust-"));
  const lock = { version: 1, writtenBy: "test", analysis: "runward-analysis/1", files: {} };
  const all = { "runward/scaffold-lock.json": JSON.stringify(lock), ...files };
  for (const [rel, text] of Object.entries(all)) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); }
  try { return analyzeDelivery(join(dir, "runward")); } finally { rmSync(dir, { recursive: true, force: true }); }
}
const core = (...patterns) => ["# Territory", "", "| Pattern | Category | Effect | Why |", "|---|---|---|---|",
  ...patterns.map((p) => `| \`${p}\` | \`domain-core\` | declare | the crate's own source, declared for the test |`), ""].join("\n");
const cites = (...pointers) => ["# Architecture", "", "## Rule conformance", "", "| Rule | Status | Evidence |", "|---|---|---|",
  `| rust-symbol | applied | ${pointers.map((p) => `file:${p}`).join("; ")} |`, ""].join("\n");
const at = (r, path) => r.findings.filter((f) => f.path === path).map((f) => `${f.family}/${f.check}:${f.line}`);

const RUST = {
  "code/src/lib.rs": [
    "pub mod domain;",
    "use crate::domain::triage;",
    "pub fn run() -> bool { triage(\"support\") }",
    "",
  ].join("\n"),
  "code/src/domain.rs": [
    "pub fn triage(text: &str) -> bool { !text.is_empty() }",
    "",
  ].join("\n"),
};

test("ADR-0133: a Rust file joins the analysed set and leaves the unread disclosure, with its imports and exports read", () => {
  const r = delivery({ "runward/territory.md": core("code/src/**"), ...RUST });
  assert.equal(r.findings.length, 0, JSON.stringify(r.findings));
  assert.ok(r.files.analysed >= 2, "both .rs files are analysed");
  assert.ok(!r.notAnalyzed.some((n) => n.what.includes("Rust")), JSON.stringify(r.notAnalyzed));
  assert.ok(!r.notAnalyzed.some((n) => n.what.includes("domain-core files in a language")), JSON.stringify(r.notAnalyzed));
});

test("ADR-0133: a .rs import of a name its target does not export reddens (linkage, not a presence check)", () => {
  const files = {
    "runward/territory.md": core("code/src/**"),
    "runward/architecture.md": cites("code/src/lib.rs#run"),
    "code/src/lib.rs": "pub mod domain;\nuse crate::domain::missing;\npub fn run() -> bool { true }\n",
    "code/src/domain.rs": "pub fn triage(text: &str) -> bool { !text.is_empty() }\n",
  };
  const r = delivery(files);
  assert.deepEqual(at(r, "code/src/lib.rs"), ["linkage/import-not-exported:2"], JSON.stringify(r.findings));
  assert.match(r.findings[0].message, /imports `missing` from `crate::domain` \(code\/src\/domain\.rs\), which exports no such name/);
});

test("ADR-0133: a core .rs module importing a capability outside the boundary reddens (the network)", () => {
  const files = {
    "runward/territory.md": core("code/src/**"),
    "code/src/lib.rs": "use std::net::TcpListener;\npub fn listen() { let _ = TcpListener::bind(\"127.0.0.1:0\"); }\n",
  };
  const r = delivery(files);
  assert.deepEqual(at(r, "code/src/lib.rs"), ["capability/network:1"], JSON.stringify(r.findings));
});

test("ADR-0133: a cited symbol in a .rs file is re-derived from the exported set", () => {
  const files = {
    "runward/territory.md": core("code/src/**"),
    "runward/architecture.md": cites("code/src/lib.rs#run"),
    ...RUST,
  };
  const r = delivery(files);
  assert.deepEqual(r.findings, [], JSON.stringify(r.findings));
  assert.ok(!r.notAnalyzed.some((n) => n.what.includes("cited symbols in files")), JSON.stringify(r.notAnalyzed));
});

test("ADR-0133: a cited symbol carried only by a string is not carried by code", () => {
  const files = {
    "runward/territory.md": core("code/src/**"),
    "runward/architecture.md": cites("code/src/lib.rs#run"),
    "code/src/lib.rs": "pub fn other() { let _s = \"run\"; }\n",
  };
  const r = delivery(files);
  assert.deepEqual(at(r, "code/src/lib.rs"), ["symbol/symbol-only-in-comments:1"], JSON.stringify(r.findings));
});

test("ADR-0133: `#[cfg(…)]` feature-gated items are disclosed, never silently read", () => {
  const r = delivery({
    "runward/territory.md": core("code/src/**"),
    "code/src/lib.rs": "#[cfg(feature = \"extra\")]\npub fn gated() {}\npub fn plain() {}\n",
  });
  assert.ok(r.notAnalyzed.some((n) => n.what.includes("cfg feature-gated items")), JSON.stringify(r.notAnalyzed));
});

test("ADR-0133: a language no plugin covers still reads the fallback line and meets mechanical, unchanged", () => {
  const dir = mkdtempSync(join(tmpdir(), "rw-analyze-rust-py-"));
  try {
    execFileSync("git", ["init", "-q", "."], { cwd: dir });
    execFileSync(process.execPath, [CLI, "--yes", "init", "--example"], { cwd: dir, env, stdio: "pipe" });
    mkdirSync(join(dir, "code", "tools"), { recursive: true });
    writeFileSync(join(dir, "code", "tools", "convert.py"), "def convert(x):\n    return x\n");
    const j = JSON.parse(spawnSync(process.execPath, [CLI, "check", "--strict", "--json"], { cwd: dir, env, encoding: "utf8" }).stdout);
    assert.equal(j.exitCode, 0);
    assert.match(j.levels.fallback, /Python is not analysed/);
    assert.deepEqual(j.require, { level: "mechanical", met: true });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** A Rust domain-core beside the example's own core: `lib.rs` imports `triage` from `domain.rs`, and the
 *  mission cites `run`. The territory binds the crate to `domain-core`. */
function rustMission() {
  const dir = mkdtempSync(join(tmpdir(), "rw-analyze-rust-m-"));
  execFileSync("git", ["init", "-q", "."], { cwd: dir });
  execFileSync(process.execPath, [CLI, "--yes", "init", "--example"], { cwd: dir, env, stdio: "pipe" });
  mkdirSync(join(dir, "code", "rust"), { recursive: true });
  writeFileSync(join(dir, "code", "rust", "lib.rs"), [
    "pub mod domain;",
    "use crate::domain::triage;",
    "pub fn run() -> bool { triage(\"support\") }",
    "",
  ].join("\n"));
  writeFileSync(join(dir, "code", "rust", "domain.rs"), "pub fn triage(text: &str) -> bool { !text.is_empty() }\n");
  const territory = join(dir, "runward", "territory.md");
  writeFileSync(territory, readFileSync(territory, "utf8") + "| `code/rust/**` | `domain-core` | declare | the Rust core, declared for the test |\n");
  const arch = join(dir, "runward", "architecture.md");
  writeFileSync(arch, readFileSync(arch, "utf8").replace("file:code/src/core/ports/model-provider.port.ts#TriageModelPort;", "file:code/src/core/ports/model-provider.port.ts#TriageModelPort; file:code/rust/lib.rs#run;"));
  return dir;
}

test("ADR-0133: a Rust domain-core reaches re-derived under the lock and under --require, exit 0, re-deriving a cited symbol and an import linkage", () => {
  const dir = rustMission();
  try {
    const byName = JSON.parse(spawnSync(process.execPath, [CLI, "check", "--strict", "--require", "re-derived", "--json"], { cwd: dir, env, encoding: "utf8" }).stdout);
    assert.equal(byName.exitCode, 0, JSON.stringify(byName.levels));
    assert.equal("fallback" in byName.levels, false, JSON.stringify(byName.levels.fallback));
    assert.deepEqual(byName.require, { level: "re-derived", met: true });
    const byLock = JSON.parse(spawnSync(process.execPath, [CLI, "check", "--strict", "--json"], { cwd: dir, env, encoding: "utf8" }).stdout);
    assert.equal(byLock.exitCode, 0, JSON.stringify(byLock.levels));
    assert.equal("fallback" in byLock.levels, false);
    assert.deepEqual(byLock.require, { level: "re-derived", met: true });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("ADR-0133: a planted mismatch reddens: a .rs import of a name its target does not export", () => {
  const dir = rustMission();
  try {
    writeFileSync(join(dir, "code", "rust", "lib.rs"), "pub mod domain;\nuse crate::domain::missing;\npub fn run() -> bool { true }\n");
    const j = JSON.parse(spawnSync(process.execPath, [CLI, "check", "--strict", "--json"], { cwd: dir, env, encoding: "utf8" }).stdout);
    assert.equal(j.exitCode, 1, JSON.stringify(j));
    const finding = j.analysis.findings.find((f) => f.family === "linkage" && f.check === "import-not-exported");
    assert.ok(finding, JSON.stringify(j.analysis.findings));
    assert.equal(finding.path, "code/rust/lib.rs");
    assert.equal(finding.line, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
