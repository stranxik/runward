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
import { readRust } from "../../dist/lib/rust-reader.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "dist", "cli.js");
const env = { ...process.env, NO_COLOR: "1", RUNWARD_YES: "1" };

// A synthetic mission, as the false-reds bench reads one: a lock pinning the policy, and the files.
function delivery(files, pin = "runward-analysis/2") {
  const dir = mkdtempSync(join(tmpdir(), "rw-analyze-rust-"));
  const lock = { version: 1, writtenBy: "test", analysis: pin, files: {} };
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

test("ADR-0134: the same Rust mission pinned on runward-analysis/1 falls back to mechanical, as under 0.47.0, and update leaves its pin", () => {
  const dir = rustMission();
  try {
    const file = join(dir, "runward", "scaffold-lock.json");
    const lock = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(lock.analysis, "runward-analysis/2", "init pins the current policy");
    writeFileSync(file, `${JSON.stringify({ ...lock, analysis: "runward-analysis/1" }, null, 2)}\n`);
    const j = JSON.parse(spawnSync(process.execPath, [CLI, "check", "--strict", "--json"], { cwd: dir, env, encoding: "utf8" }).stdout);
    assert.equal(j.exitCode, 0, JSON.stringify(j.levels));
    assert.equal(j.levels.fallback, "re-derived: not reachable, Rust is not analysed; this run requires mechanical");
    assert.ok(j.analysis.notAnalyzed.some((n) => n.what === "Rust source (the policy reads JavaScript and TypeScript)" && n.files === 2), JSON.stringify(j.analysis.notAnalyzed));
    execFileSync(process.execPath, [CLI, "--yes", "update"], { cwd: dir, env, stdio: "pipe" });
    assert.equal(JSON.parse(readFileSync(file, "utf8")).analysis, "runward-analysis/1");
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

/** A `PluginContext` whose tree is the given files, for direct `readRust` parser tests. */
const ctxFor = (files = {}) => ({ exists: (rel) => Object.hasOwn(files, rel), read: () => null });
const exported = (f) => f.symbols.filter((s) => s.exported).map((s) => s.name);

test("reads a real Rust test name, not the word `fn`", () => {
  const f = readRust("src/lib.rs", "#[test]\nfn alpha() {}\n", ctxFor());
  assert.deepEqual(f.tests.map((t) => t.name), ["alpha"]);
});

test("reads pub async/const/unsafe/extern fn names and exports them", () => {
  const src = "pub async fn run() {}\npub const fn foo() {}\npub unsafe fn u() {}\npub extern \"C\" fn f() {}\n";
  const f = readRust("src/lib.rs", src, ctxFor());
  for (const n of ["run", "foo", "u", "f"]) assert.ok(exported(f).includes(n), `${n} exported: ${JSON.stringify(f.symbols)}`);
});

test("impl-block methods are not module exports", () => {
  const f = readRust("src/lib.rs", "pub struct Foo;\nimpl Foo {\n  pub fn new() -> Foo { Foo }\n}\n", ctxFor());
  assert.ok(!f.symbols.some((s) => s.name === "new"), JSON.stringify(f.symbols));
  assert.ok(exported(f).includes("Foo"));
});

test("brace-group use: trailing comma, no comma, single-item, nested", () => {
  let f = readRust("src/lib.rs", "use crate::domain::{triage, summary,};\n", ctxFor());
  assert.deepEqual(f.imports[0].names.map((n) => n.name), ["triage", "summary"], "trailing comma");
  f = readRust("src/lib.rs", "use crate::domain::{triage, summary};\n", ctxFor());
  assert.deepEqual(f.imports[0].names.map((n) => n.name), ["triage", "summary"], "no trailing comma");
  f = readRust("src/lib.rs", "use std::net::{TcpListener};\n", ctxFor());
  assert.deepEqual(f.imports[0].names.map((n) => n.name), ["TcpListener"], "single item");
  assert.equal(f.imports[0].module, "std::net");
  f = readRust("src/lib.rs", "use crate::domain::{model::{A, B}, helper};\n", ctxFor());
  assert.deepEqual(f.imports.map((i) => [i.spec, i.names.map((n) => n.name)]),
    [["crate::domain::model", ["A", "B"]], ["crate::domain", ["helper"]]], "nested");
  f = readRust("src/lib.rs", "use std::{env, process};\n", ctxFor());
  assert.deepEqual(f.imports.map((i) => i.module), ["std::env", "std::process"]);
});

test("pub(crate)/pub(super)/pub(in …) use re-exports its names, and is not a star re-export", () => {
  for (const vis of ["pub(crate)", "pub(super)", "pub(in crate::x)"]) {
    const f = readRust("src/api.rs", `${vis} use crate::domain::triage;\n`, ctxFor());
    assert.ok(f.symbols.some((s) => s.name === "triage" && s.exported), `${vis}: ${JSON.stringify(f.symbols)}`);
    assert.deepEqual(f.reExports, [], `${vis} must not enter reExports`);
  }
});

test("recognizes #[tokio::test] and reads #[ignore] as skipped", () => {
  const f = readRust("tests/async_test.rs", "#[tokio::test]\n#[ignore]\nasync fn it_works() {}\n", ctxFor());
  assert.deepEqual(f.tests.map((t) => ({ name: t.name, skipped: t.skipped })), [{ name: "it_works", skipped: true }]);
});

test("two cfg-gated files are both disclosed (no regex lastIndex leak)", () => {
  const src = "#[cfg(feature = \"extra\")]\npub fn gated() {}\n";
  const f1 = readRust("src/a.rs", src, ctxFor());
  const f2 = readRust("src/b.rs", src, ctxFor());
  assert.equal(f1.gaps.some((g) => g.id === "cfg-gated"), true, JSON.stringify(f1.gaps));
  assert.equal(f2.gaps.some((g) => g.id === "cfg-gated"), true, JSON.stringify(f2.gaps));
});

test("a raw string with a backslash does not swallow the rest of the file", () => {
  const src = 'pub fn g() -> bool { true }\nconst _S: &str = r"\\";\nuse std::net::TcpListener;\npub fn h() {}\n';
  const f = readRust("src/lib.rs", src, ctxFor());
  assert.ok(exported(f).includes("g") && exported(f).includes("h"), JSON.stringify(f.symbols));
  assert.ok(f.imports.some((i) => i.module === "std::net"), JSON.stringify(f.imports));
});

test("a multi-line raw string keeps line numbers exact", () => {
  const src = 'const _S: &str = r#"a\nb\nc"#;\nuse std::net::TcpListener;\npub fn h() {}\n';
  const f = readRust("src/lib.rs", src, ctxFor());
  assert.equal(f.imports.find((i) => i.module === "std::net")?.line, 4, JSON.stringify(f.imports));
});

test("an escaped newline in a normal string keeps line numbers exact", () => {
  const src = 'const _S: &str = "a\\\nb";\nuse std::net::TcpListener;\npub fn h() {}\n';
  const f = readRust("src/lib.rs", src, ctxFor());
  assert.equal(f.imports.find((i) => i.module === "std::net")?.line, 3, JSON.stringify(f.imports));
});

test("use std::env/net/process; each opens its capability in the core", () => {
  const cases = { env: "capability/environment", net: "capability/network", process: "capability/process-execution" };
  for (const [mod, check] of Object.entries(cases)) {
    const files = {
      "runward/territory.md": core("code/src/**"),
      "code/src/lib.rs": `use std::${mod};\npub fn f() {}\n`,
    };
    const r = delivery(files);
    assert.deepEqual(at(r, "code/src/lib.rs"), [`${check}:1`], `std::${mod}: ${JSON.stringify(r.findings)}`);
  }
});

test("fully-qualified std paths in a core file redden", () => {
  const cases = [
    ["std::net::TcpListener::bind", "capability/network"],
    ["std::process::Command::new", "capability/process-execution"],
    ["std::env::var", "capability/environment"],
  ];
  for (const [path, check] of cases) {
    const files = {
      "runward/territory.md": core("code/src/**"),
      "code/src/lib.rs": `pub fn f() { ${path}("x"); }\n`,
    };
    const r = delivery(files);
    assert.deepEqual(at(r, "code/src/lib.rs"), [`${check}:1`], `${path}: ${JSON.stringify(r.findings)}`);
  }
});

test("nested crate::, module-only and use super:: paths resolve to their module files", () => {
  const files = {
    "runward/territory.md": core("code/src/**"),
    "code/src/lib.rs": ["pub mod domain;", "pub mod a;", "pub mod helper;", "use crate::domain;", "pub fn run() -> bool { domain::triage(\"x\") }", ""].join("\n"),
    "code/src/domain.rs": "use super::helper;\npub fn triage(text: &str) -> bool { helper::go(text) }\n",
    "code/src/helper.rs": "pub fn go(text: &str) -> bool { !text.is_empty() }\n",
    "code/src/a.rs": "pub mod b;\n",
    "code/src/a/b.rs": "pub mod c;\npub fn other() -> bool { true }\n",
    "code/src/a/b/c.rs": "use crate::a::b::other;\npub fn run() -> bool { other() }\n",
  };
  const r = delivery(files);
  assert.deepEqual(r.findings, [], JSON.stringify(r.findings));
  assert.ok(!r.notAnalyzed.some((n) => n.what.includes("mod declarations not resolved")));
});

test("inline #[cfg(test)] mod tests does not redden a core file", () => {
  const files = {
    "runward/territory.md": core("code/src/**"),
    "code/src/lib.rs": "pub fn run() -> bool { true }\n#[cfg(test)]\nmod tests {\n  use std::net::TcpListener;\n  #[test]\n  fn it_works() {}\n}\n",
  };
  const r = delivery(files);
  assert.deepEqual(r.findings, [], JSON.stringify(r.findings));
});

test("a pub use barrel feeds the exported set: a planted mismatch reddens", () => {
  const files = {
    "runward/territory.md": core("code/src/**"),
    "code/src/lib.rs": "use crate::api::missing;\npub fn run() -> bool { true }\n",
    "code/src/api.rs": "pub use crate::domain::triage;\n",
    "code/src/domain.rs": "pub fn triage(text: &str) -> bool { !text.is_empty() }\n",
  };
  const r = delivery(files);
  assert.deepEqual(at(r, "code/src/lib.rs"), ["linkage/import-not-exported:1"], JSON.stringify(r.findings));
});

test("Rust test cases are counted, and their bodies are disclosed as not read for test-integrity", () => {
  const files = {
    "runward/territory.md": core("code/src/**"),
    "code/src/lib.rs": "pub fn run() -> bool { true }\n",
    "code/tests/integration.rs": "#[test]\nfn it_works() {}\n",
  };
  const r = delivery(files);
  assert.deepEqual(r.findings, [], JSON.stringify(r.findings));
  assert.ok(r.notAnalyzed.some((n) => n.what.includes("test-integrity")), JSON.stringify(r.notAnalyzed));
});

test("nested use items link to their own module and public aliases name the re-export", () => {
  const files = {
    "runward/territory.md": core("code/src/**"),
    "code/src/lib.rs": "pub mod api;\npub mod domain;\nuse crate::api::Shown;\n",
    "code/src/api.rs": "pub(crate) use crate::domain::{model::{A as Shown, Missing}, helper};\n",
    "code/src/domain.rs": "pub mod model;\npub fn helper() {}\n",
    "code/src/domain/model.rs": "pub struct A;\n",
  };
  const r = delivery(files);
  assert.deepEqual(at(r, "code/src/lib.rs"), []);
  assert.deepEqual(at(r, "code/src/api.rs"), ["linkage/import-not-exported:1"]);
});

test("an out-of-line cfg(test) declaration does not hide production imports", () => {
  const f = readRust("src/lib.rs", "#[cfg(test)] mod tests;\npub fn run() { std::env::var(\"X\"); }\n", ctxFor());
  assert.ok(exported(f).includes("run"));
  assert.deepEqual(f.imports.map((i) => i.module), ["std::env"]);
});

test("a delivered Cargo workspace is disclosed even when local file imports resolve", () => {
  const r = delivery({
    ...RUST,
    "code/Cargo.toml": "[workspace]\nmembers = []\n",
  });
  assert.ok(r.notAnalyzed.some((n) => n.what.includes("workspace membership")
    && n.examples.includes("code/Cargo.toml")), JSON.stringify(r.notAnalyzed));
});

// Paths written in full, with no `use`: judged like the import they stand for, or disclosed.
const inCoreFile = (src, more = {}) => delivery({ "runward/territory.md": core("code/src/**"), "code/src/lib.rs": src, ...more });
const discloses = (r, words) => r.notAnalyzed.some((n) => n.what.includes(words));
const OPEN_CRATE = "may name an external crate";

test("a qualified path to an external crate reddens the core like its `use`", () => {
  const cases = [
    ["pub fn f(){ let c = reqwest::blocking::Client::new(); }", ["capability/network:1", "boundary/core-import-package:1"]],
    ["pub fn f(){ let c = ::reqwest::Client::new(); }", ["capability/network:1", "boundary/core-import-package:1"]],
    ["pub fn f(e: reqwest::Error) {}", ["capability/network:1", "boundary/core-import-package:1"]],
    ["pub fn f(){ println!(\"{:?}\", reqwest::get(\"x\")); }", ["capability/network:1", "boundary/core-import-package:1"]],
    ["#[tokio::main]\nasync fn main() {}", ["capability/network:1", "boundary/core-import-package:1"]],
    ["extern crate reqwest as web;\npub fn f(){ web::get(\"x\"); }", ["capability/network:2", "boundary/core-import-package:2"]],
    ["#[derive(serde::Serialize)]\npub struct A;", ["boundary/core-import-package:1"]],
    ["pub struct A;\nimpl ::serde::Serialize for A {}", ["boundary/core-import-package:2"]],
  ];
  for (const [src, expected] of cases) {
    const r = inCoreFile(`${src}\n`);
    assert.deepEqual(at(r, "code/src/lib.rs").sort(), [...expected].sort(), `${src}: ${JSON.stringify(r.findings)}`);
  }
});

test("std renamed by `use std as s`, and a qualified std::fs, redden like their `use`", () => {
  let r = inCoreFile("use std as s;\npub fn f(){ s::net::TcpListener::bind(\"x\"); }\n");
  assert.ok(at(r, "code/src/lib.rs").includes("capability/network:2"), JSON.stringify(r.findings));
  r = inCoreFile("pub fn f(){ std::fs::read(\"x\"); }\n");
  assert.deepEqual(at(r, "code/src/lib.rs"), ["boundary/core-import-builtin:1"], JSON.stringify(r.findings));
});

test("a module both imported and written in full is one finding, at the import", () => {
  let r = inCoreFile("use reqwest::Client;\npub fn f(){ reqwest::blocking::get(\"x\"); reqwest::get(\"y\"); }\n");
  assert.deepEqual(at(r, "code/src/lib.rs").sort(), ["boundary/core-import-package:1", "capability/network:1"], JSON.stringify(r.findings));
  r = inCoreFile("use std::net::TcpListener;\npub fn f(){ std::net::UdpSocket::bind(\"x\"); std::net::UdpSocket::bind(\"y\"); }\n");
  assert.deepEqual(at(r, "code/src/lib.rs"), ["capability/network:1"], JSON.stringify(r.findings));
});

test("local names, language names and test-only code are no external crate", () => {
  const cases = {
    "local module": "mod domain;\npub fn f(){ domain::go(); }",
    "inline module named like a crate": "mod reqwest { pub fn get() {} }\npub fn f(){ reqwest::get(); }",
    "name brought in by use": "use crate::domain;\nuse crate::domain::inner as http;\npub fn f(){ domain::go(); http::go(); }",
    "types, enums and Self": "pub enum Kind { A }\npub struct Foo;\nimpl Foo { pub fn new() -> Self { Self::make(Kind::A) } }\npub fn f(){ Foo::new(); Vec::<u8>::new(); }",
    "generics": "pub fn f<T: Default, u: Default>() { T::default(); u::default(); }\npub fn g<T: Iterator>(x: T::Item) {}",
    "associated paths": "pub fn f() { <Foo as Bar>::baz::qux(); Vec::<u8>::a::b(); }",
    "relative paths": "pub fn f(){ crate::domain::go(); self::domain::go(); super::domain::go(); }",
    "primitives": "pub fn f(){ str::from_utf8(b\"x\"); u32::from(1u8); char::from_digit(1, 10); }",
    "comments and strings": "// reqwest::get\npub fn f() -> &'static str { \"reqwest::get()\" }",
    "macro names": "pub fn f(){ println!(\"x\"); if !(true) {} }",
    "tool attributes": "#[rustfmt::skip]\n#[allow(clippy::all)]\npub fn f() {}",
    "raw identifier": "mod r#async;\npub fn f(){ r#async::go(); }",
    "precise capturing": "pub fn f<'a>(x: &'a u8) -> impl Sized + use<'a> { x }",
    "cfg(test) module": "#[cfg(test)]\n#[allow(dead_code)]\nmod tests { fn f(){ reqwest::get(\"x\"); std::net::TcpListener::bind(\"x\"); } }",
    "cfg(test) items": "#[cfg(test)]\nfn f<A, B>(a: A, b: B){ reqwest::get(\"x\"); }\npub struct S { #[cfg(test)] c: reqwest::Client, pub d: u8 }",
    "test function": "#[tokio::test]\nasync fn t(){ reqwest::get(\"x\"); }",
  };
  for (const [what, src] of Object.entries(cases)) {
    const r = inCoreFile(`${src}\n`, { "code/src/domain.rs": "pub mod inner;\npub fn go() {}\n", "code/src/domain/inner.rs": "pub fn go() {}\n" });
    assert.deepEqual(r.findings, [], `${what}: ${JSON.stringify(r.findings)}`);
    assert.ok(!discloses(r, OPEN_CRATE), `${what}: ${JSON.stringify(r.notAnalyzed)}`);
  }
});

test("code after a test-only item is still read", () => {
  for (const item of ["#[cfg(test)]\nuse reqwest;", "#[cfg(test)]\nfn t() { a(); }", "#[cfg(test)]\nmod fake;", "#[cfg(test)]\nconst A: [u8; 2] = [1, 2];"]) {
    const r = inCoreFile(`${item}\npub fn f(){ std::fs::read("x"); }\n`);
    assert.ok(at(r, "code/src/lib.rs").includes("boundary/core-import-builtin:3"), `${item}: ${JSON.stringify(r.findings)}`);
  }
});

test("a crate name the reader cannot settle is disclosed, not judged and not silent", () => {
  const cases = {
    "glob import": "use crate::domain::*;\npub fn f(){ reqwest::get(\"x\"); }",
    "included file": "include!(\"gen.rs\");\npub fn f(){ reqwest::get(\"x\"); }",
    "macro arguments": "pub fn f(){ quote! { reqwest::get(1) }; }",
    "2015 root path": "pub fn f(){ ::domain::go(); }",
    "own library": "pub fn f(){ my_app::go(); }",
  };
  const more = { "code/src/domain.rs": "pub fn go() {}\n", "code/Cargo.toml": "[package]\nname = \"my-app\"\n" };
  for (const [what, src] of Object.entries(cases)) {
    const r = inCoreFile(`${src}\n`, more);
    assert.deepEqual(r.findings, [], `${what}: ${JSON.stringify(r.findings)}`);
    assert.ok(discloses(r, OPEN_CRATE), `${what}: ${JSON.stringify(r.notAnalyzed)}`);
  }
  // A glob over an enum or a std prelude brings in no module: the name stays settled.
  for (const glob of ["use crate::domain::Kind::*;", "use std::io::prelude::*;"]) {
    const f = readRust("src/lib.rs", `${glob}\npub fn f(){ reqwest::get("x"); }\n`, ctxFor());
    assert.ok(f.imports.some((i) => i.module === "reqwest"), glob);
  }
});

// ADR-0134: the standard library the core may use with no row, and everything else, in both spellings.
const checksOf = (src, more) => at(inCoreFile(`${src}\n`, more), "code/src/lib.rs");
const both = (path) => [`use ${path};`, `pub fn f() { let _ = ${path}; }`];

test("a core that only uses the pure standard library is green in both spellings, under std, core and alloc", () => {
  for (const path of ["std::fmt::Display", "std::collections::HashMap", "std::collections::hash_map::Entry", "std::cmp::Ordering", "std::cell::RefCell",
    "std::rc::Rc", "std::hash::Hash", "std::f64::consts::PI", "std::future::Future", "std::time::Duration", "std::sync::Arc", "std::mem::swap",
    "core::fmt::Display", "core::time::Duration", "alloc::vec::Vec", "alloc::collections::BTreeMap", "alloc::sync::Arc"]) {
    for (const src of both(path)) {
      const r = inCoreFile(`${src}\n`);
      assert.deepEqual(r.findings, [], `${src}: ${JSON.stringify(r.findings)}`);
      assert.ok(!r.notAnalyzed.some((n) => n.what.includes("Rust paths")), `${src}: ${JSON.stringify(r.notAnalyzed)}`);
    }
  }
  for (const src of ["use std::cmp::Ordering::*;", "use std::fmt::{self, Display};\npub fn f(x: &mut fmt::Formatter) {}", "use std::collections::*;", "use std::time::{Duration};",
    "use std::hash;\npub fn f<T: hash::Hash>(t: T) {}", "use std as s;\npub fn f(x: s::fmt::Error) {}", "pub fn f() { std::panic!(\"x\"); std::format!(\"x\"); std::assert_eq!(1, 1); }"]) {
    assert.deepEqual(checksOf(src), [], src);
  }
});

test("a standard library module that reaches outside the process, or mixes both, is red in both spellings", () => {
  for (const path of ["std::io::stdin", "std::io::Error", "std::thread::spawn", "std::time::Instant", "std::time::SystemTime", "std::sync::Mutex", "std::sync::atomic::AtomicU8",
    "std::path::Path", "std::ffi::CString", "std::os::fd::AsFd", "std::alloc::alloc", "std::ptr::read_volatile", "std::panic::catch_unwind", "std::hint::spin_loop",
    "std::task::Waker", "std::random::random", "std::backtrace::Backtrace", "std::fs::read", "std::hash::RandomState", "std::collections::hash_map::RandomState",
    "core::ptr::read_volatile", "core::net::IpAddr", "alloc::alloc::alloc"]) {
    for (const src of both(path)) assert.deepEqual(checksOf(src), ["boundary/core-import-builtin:1"], src);
  }
  for (const [src, line] of [["use std::time::{Duration, Instant};", 1], ["use std::time;", 1], ["use std::hash::*;", 1], ["use std::collections::hash_map::*;", 1],
    ["use std::hash;\npub fn f() { hash::RandomState::new(); }", 2], ["use std::collections::hash_map;\npub fn f() { hash_map::RandomState::new(); }", 2],
    ["pub fn f(d: std::time::Duration) {}\npub fn g() { std::time::Instant::now(); }", 2], ["pub fn f() { std::println!(\"x\"); }", 1]]) {
    assert.deepEqual(checksOf(src), [`boundary/core-import-builtin:${line}`], src);
  }
  const r = inCoreFile("use std::time::{Duration, Instant};\n");
  assert.match(r.findings[0].message, /module `std::time` \(`std::time::Instant`\) in the declared domain core/);
});

test("one row of analysis.md allows a module in both spellings, `core` and `alloc` included; outside the core nothing is judged", () => {
  const row = { "runward/analysis.md": "# Analysis\n\n## Allowed imports in the domain core\n\n| Module | Why |\n|---|---|\n| `std::sync` | a lock around an in-memory index, no other thread is started |\n" };
  for (const src of [...both("std::sync::Mutex"), ...both("core::sync::atomic::AtomicU8")]) assert.deepEqual(checksOf(src, row), [], src);
  const outside = delivery({ "runward/territory.md": core("code/other/**"), "code/src/lib.rs": both("std::thread::spawn").join("\n") });
  assert.deepEqual(outside.findings, []);
});

/** A core under `src/domain` beside an adapter and the crate root, both outside it. */
const inDomain = (src, more = {}) => delivery({
  "runward/territory.md": core("code/src/domain/**", "code/src/domain.rs"),
  "code/src/lib.rs": "pub mod domain;\npub mod adapters;\n",
  "code/src/adapters.rs": "pub mod db;\npub fn x() {}\npub enum E { A }\n",
  "code/src/adapters/db.rs": "pub fn q() {}\n",
  "code/src/domain.rs": "pub mod a;\npub mod kind;\nstruct Private;\nfn helper() {}\npub enum Kind { A, B }\npub mod inner { pub struct In; }\n",
  "code/src/domain/kind.rs": "pub struct K;\n",
  "code/src/domain/a.rs": `${src}\n`, ...more,
});
const ofA = (r) => at(r, "code/src/domain/a.rs");
const OPEN_LOCAL = "the crate's own modules written in full";
const OPEN_USE = "crate-relative imports that could not be resolved";

test("a path to another module of the crate, written in full, is judged like its `use`", () => {
  for (const src of ["use crate::adapters::x;", "pub fn f() { crate::adapters::x(); }", "pub fn f() { super::super::adapters::x(); }", "pub fn f() { crate::adapters::E::A; }",
    "pub fn f() { println!(\"{}\", crate::adapters::x()); }", "mod t { fn f() { super::super::super::adapters::x(); } }", "mod t { use super::super::super::adapters::x; }"]) {
    assert.deepEqual(ofA(inDomain(src)), ["boundary/core-import-outside:1"], src);
  }
  assert.deepEqual(ofA(inDomain("use crate as c;\npub fn f() { c::adapters::x(); }")), ["boundary/core-import-outside:2"]);
  // One finding for one module, the import's; another module is another finding.
  assert.deepEqual(ofA(inDomain("use crate::adapters::x;\npub fn f() { crate::adapters::x();\n crate::adapters::db::q(); }")), ["boundary/core-import-outside:1", "boundary/core-import-outside:3"]);
  assert.match(inDomain("pub fn f() { crate::adapters::x(); }").findings[0].message, /import of `crate::adapters` \(code\/src\/adapters\.rs\)/);
});

test("valid Rust that stays in the core has no finding, imported or written in full", () => {
  for (const src of ["use crate::domain::Kind::{A, B};", "use crate::domain::Kind::*;", "use super::{Private, helper};", "use crate::domain::Private;", "use crate::domain::inner::In;",
    "mod sub { pub fn z() {} }\nuse sub::z;", "enum Q { A }\nuse Q::A;", "enum Q { A }\nuse self::Q::*;", "use crate::domain;\nuse domain::Kind;", "use super::*;",
    "fn g() {}\nmod t { fn f() { super::g(); super::super::helper(); super::super::super::domain::helper(); } }",
    "pub fn f() { crate::domain::kind::K; super::helper(); self::g(); crate::domain::Kind::A; super::super::domain::kind::K; crate::domain::inner::In; }\nfn g() {}",
    "pub(in crate::domain) fn f() {}", "#[cfg(test)]\nuse crate::adapters::x;", "#[cfg(test)]\nfn f() { crate::adapters::x(); }"]) {
    const r = inDomain(src);
    assert.deepEqual(r.findings, [], `${src}: ${JSON.stringify(r.findings)}`);
    assert.ok(!discloses(r, OPEN_LOCAL) && !discloses(r, OPEN_USE), `${src}: ${JSON.stringify(r.notAnalyzed)}`);
  }
});

test("a crate path the reading cannot settle is disclosed, imported or written in full, never judged", () => {
  const moved = { "code/src/lib.rs": "pub mod domain;\n#[path = \"elsewhere/x.rs\"]\npub mod gone;\n" };
  for (const [src, words] of [["use crate::gone::x;", OPEN_USE], ["pub fn f() { crate::gone::x(); }", OPEN_LOCAL], ["pub fn f() { crate::exported!(); }", OPEN_LOCAL],
    ["pub fn f() { quote! { crate::adapters::x() }; }", OPEN_LOCAL]]) {
    const r = inDomain(src, moved);
    assert.deepEqual(ofA(r), [], `${src}: ${JSON.stringify(r.findings)}`);
    assert.ok(discloses(r, words), `${src}: ${JSON.stringify(r.notAnalyzed)}`);
  }
  // `super` is not the directory's module when the file is placed by `#[path]`.
  const placed = { "code/src/domain.rs": "pub mod kind;\n", "code/src/domain/kind.rs": "#[path = \"a.rs\"]\nmod a;\nstruct Local;\n" };
  const r = inDomain("use super::Local;", placed);
  assert.deepEqual(r.findings, [], JSON.stringify(r.findings));
  assert.ok(discloses(r, OPEN_USE), JSON.stringify(r.notAnalyzed));
});

test("a name the target does not declare still reddens; one a macro declares does not", () => {
  assert.deepEqual(ofA(inDomain("use crate::domain::kind::Gone;")), ["linkage/import-not-exported:1"]);
  for (const kind of ["lazy_static! { pub static ref G: u8 = 1; }\n", "#[make_varule(G)]\npub struct K;\n", "extern \"C\" { pub fn G(); }\n", "pub static mut G: u8 = 0;\n"]) {
    assert.deepEqual(inDomain("use crate::domain::kind::G;", { "code/src/domain/kind.rs": kind }).findings, [], kind);
  }
});

test("a word that holds `fn` opens no item", () => {
  const f = readRust("src/lib.rs", "use std::future::poll_fn;\n\npub(crate) async fn read() {}\nfn Pair() {}\npub struct Pair;\n", ctxFor());
  assert.deepEqual(f.symbols.filter((s) => s.exported).map((s) => s.name), ["read", "Pair"]);
});

test("an allowed import does not hide a qualified path the allowance does not cover", () => {
  const f = readRust("src/lib.rs", "use serde::de::Visitor;\npub fn f(){ serde::ser::go(); serde::ser::Error::new(); }\n", ctxFor());
  assert.deepEqual(f.imports.map((i) => [i.spec, i.qualified ?? false]), [["serde::de", false], ["serde::ser", true]]);
});
