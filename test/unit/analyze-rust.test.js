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
    ["pub fn f(){ let c = reqwest::blocking::Client::new(); }", ["capability/network:1"]],
    ["pub fn f(){ let c = ::reqwest::Client::new(); }", ["capability/network:1"]],
    ["pub fn f(e: reqwest::Error) {}", ["capability/network:1"]],
    ["pub fn f(){ assert!(reqwest::get(\"x\")); }", ["capability/network:1"]],
    ["#[tokio::main]\nasync fn main() {}", ["capability/network:1"]],
    ["extern crate reqwest as web;\npub fn f(){ web::get(\"x\"); }", ["capability/network:1"]],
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
  assert.deepEqual(at(r, "code/src/lib.rs").sort(), ["capability/network:1"], JSON.stringify(r.findings));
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
    "macro names": "pub fn f(){ assert!(true); if !(true) {} }",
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
    "root path of an edition the manifest does not give": "pub fn f(){ ::domain::go(); }",
    "own library": "pub fn f(){ my_app::go(); }",
  };
  const more = { "code/src/domain.rs": "pub fn go() {}\n", "code/Cargo.toml": "[package]\nname = \"my-app\"\nedition.workspace = true\n" };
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
    "core::ptr::read_volatile", "core::net::SocketAddr", "alloc::alloc::alloc"]) {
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
    "pub fn f() { assert!(crate::adapters::x()); }", "mod t { fn f() { super::super::super::adapters::x(); } }", "mod t { use super::super::super::adapters::x; }"]) {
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
  // `super` is the module that places the file by `#[path]`, not the directory's.
  const placed = { "code/src/domain.rs": "pub mod kind;\n", "code/src/domain/kind.rs": "#[path = \"a.rs\"]\nmod a;\nstruct Local;\n" };
  const r = inDomain("use super::Local;", placed);
  assert.deepEqual(r.findings, [], JSON.stringify(r.findings));
  assert.ok(!discloses(r, OPEN_USE), JSON.stringify(r.notAnalyzed));
  assert.deepEqual(ofA(inDomain("use super::Elsewhere;", placed)), ["linkage/import-not-exported:1"]);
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
  assert.deepEqual(f.imports.map((i) => [i.spec, i.qualified ?? false]), [["serde::de", false], ["serde::ser", true], ["serde::ser", true]]);
  assert.deepEqual(f.imports.map((i) => i.paths), [["serde::de::Visitor"], ["serde::ser::go"], ["serde::ser::Error::new"]]);
});

// ── The review of 2026-12-28 (ADR-0134): each defect, its neighbours, and the valid form beside it ──────────

const A = "src/domain/a.rs", M = "src/domain/mod.rs";
const allows = (...modules) => ({ "runward/analysis.md": ["# Analysis", "", "## Allowed imports in the domain core", "", "| Module | Why |", "|---|---|",
  ...modules.map((m) => `| \`${m}\` | a reason a reviewer can read |`), ""].join("\n") });
/** A 2021 crate whose core is `src/domain/**`, beside adapters and a crate root outside it. */
const probe = (files) => delivery({
  "runward/territory.md": core("src/domain/**"), "Cargo.toml": "[package]\nname = \"probe\"\nedition = \"2021\"\n",
  "src/lib.rs": "pub mod domain;\npub mod adapters;\n", "src/adapters/mod.rs": "pub mod raw;\npub fn go() {}\n",
  "src/adapters/raw.rs": "pub fn connect() {}\n", [M]: "pub mod a;\n", ...files,
});
/** Each case: the files (a text is `src/domain/a.rs`), the findings expected as `check path:line`, and words disclosed. */
function holds(cases) {
  for (const [what, [given, expected, ...words]] of Object.entries(cases)) {
    const r = probe(typeof given === "string" ? { [A]: given } : given);
    assert.deepEqual(r.findings.map((f) => `${f.check} ${f.path.replace("src/", "")}:${f.line}`).sort(), [...expected].sort(), `${what}: ${JSON.stringify(r.findings)}`);
    for (const w of words) assert.ok(discloses(r, w), `${what}: ${w} in ${JSON.stringify(r.notAnalyzed)}`);
  }
}
const OUT = "core-import-outside", STD = "core-import-builtin", INCLUDED = "brought in by `include!`";

test("F1: an inner cfg(test) covers the module it stands in, and the file only at its top", () => holds({
  "in a nested module": ["use std::net::TcpStream;\nmod tests { #![cfg(test)]\n use std::fs; }\n", ["network domain/a.rs:1"]],
  "code after that module": ["mod tests {\n #![cfg(test)]\n use std::fs; }\nuse std::net::TcpStream;\n", ["network domain/a.rs:4"]],
  "at the top of the file": ["#![cfg(test)]\nuse std::fs;\n", []],
  "a predicate that needs test": ["#![cfg(all(unix, test))]\nuse std::fs;\n", []],
  "the same on an item": ["#[cfg(all(unix, test))]\nuse std::fs;\n", []],
  "a predicate a feature can meet": ["#![cfg(any(test, feature = \"testing\"))]\nuse std::fs;\n", [`${STD} domain/a.rs:2`], "cfg feature-gated"],
  "not(test)": ["#[cfg(not(test))]\nuse std::fs;\n", [`${STD} domain/a.rs:2`]],
}));

test("F2: an included file is always disclosed, and red when it is outside the core", () => holds({
  "a literal outside": ["include!(\"../adapters/raw.rs\");\n", [`${OUT} domain/a.rs:1`], INCLUDED],
  "a raw literal, by its std path": ["std::include!(r\"../adapters/raw.rs\");\n", [`${OUT} domain/a.rs:1`], INCLUDED],
  "outside the project": ["include!(\"../../../shared.rs\");\n", [`${OUT} domain/a.rs:1`], INCLUDED],
  "inside a function": ["pub fn f() -> u8 { include!(\"../adapters/raw.rs\") }\n", [`${OUT} domain/a.rs:1`], INCLUDED],
  "generated by the build": ["include!(concat!(env!(\"OUT_DIR\"), \"/gen.rs\"));\n", [], INCLUDED],
  "beside the file": ["include!(\"table.in\");\n", [], INCLUDED],
  "under another name": ["use std::include as inc;\ninc!(\"../adapters/raw.rs\");\n", [`${STD} domain/a.rs:1`]],
  "for the tests only": ["#[cfg(test)]\nmod t { include!(\"../../adapters/raw.rs\"); }\n", []],
}));

test("F3: a path that ends on a delivered file outside the core is judged, even when the name is not settled", () => {
  const glob = { "src/adapters/mod.rs": "mod http;\npub use http::*;\n", "src/adapters/http.rs": "pub fn fetch() {}\n" };
  holds({
    "a use": [{ ...glob, [A]: "use crate::adapters::fetch;\n" }, [`${OUT} domain/a.rs:1`]],
    "in full": [{ ...glob, [A]: "pub fn f() { crate::adapters::fetch() }\n" }, [`${OUT} domain/a.rs:1`]],
    "a glob at the crate root": [{ "src/lib.rs": "pub mod domain;\npub mod adapters;\npub use adapters::*;\n", [A]: "use crate::go;\n" }, [`${OUT} domain/a.rs:1`]],
    "a glob inside the core": [{ [M]: "pub mod a;\nmod http;\npub use http::*;\n", "src/domain/http.rs": "pub fn fetch() {}\n", [A]: "use crate::domain::fetch;\n" }, [], OPEN_USE],
    "a module not delivered": [{ "src/lib.rs": "pub mod domain;\nmod gen;\n", [A]: "use crate::gen::x;\npub fn f() { crate::gen::y() }\n" }, [], OPEN_USE, OPEN_LOCAL],
    "an exported macro of the core": [{ [M]: "pub mod a;\n#[macro_export]\nmacro_rules! mine { () => {} }\n", [A]: "pub fn f() { crate::mine!() }\n" }, []],
    "an exported macro outside": [{ "src/adapters/mod.rs": "#[macro_export]\nmacro_rules! theirs { () => {} }\n", [A]: "pub fn f() { crate::theirs!() }\n" }, [`${OUT} domain/a.rs:1`]],
  });
});

test("F4: only what spawns a process is process execution; in the core the rest stays a built-in", () => {
  const main = (text) => ({ "src/main.rs": `${text}\n` });
  const RED = (line) => [`process-execution main.rs:${line}`];
  holds({
    "ExitCode": [main("use std::process::ExitCode;\nfn main() -> ExitCode { std::process::exit(1) }"), []],
    "the module, then exit": [main("use std::process;\nfn main() { process::exit(1) }"), []],
    "what a process returned": [main("use std::process::{abort, id, ExitStatus, Output, Termination};"), []],
    "Command": [main("use std::process::Command;"), RED(1)],
    "Stdio in a group": [main("use std::{fmt, process::{exit, Stdio}};"), RED(1)],
    "the module, then Command": [main("use std::process;\nfn main() { process::Command::new(\"x\"); }"), RED(2)],
    "a glob": [main("use std::process::*;\nfn main() { Command::new(\"x\"); }"), RED(1)],
    "a glob of std": [main("use std::*;\nfn main() { process::Command::new(\"x\"); }"), RED(1)],
    "the module, never named": [main("use std::process;\nfn main() {}"), RED(1)],
    "the operating system's extensions": [main("use std::os::unix::process::CommandExt;"), RED(1)],
    "ExitCode in the core": ["use std::process::ExitCode;\n", [`${STD} domain/a.rs:1`]],
    "Command in the core": ["use std::process::{exit, Command};\n", ["process-execution domain/a.rs:1", `${STD} domain/a.rs:1`]],
  });
});

test("F5: a file is a test when its declaration says so, and `tests/` counts at the package root only", () => holds({
  "cfg(test) mod tests;": [{ [M]: "pub mod a;\n#[cfg(test)]\nmod tests;\n", "src/domain/tests.rs": "use std::fs;\nmod deep;\n", "src/domain/tests/deep.rs": "use std::fs;\n" }, []],
  "under any name, in an inline module": [{ [M]: "pub mod a;\n#[cfg(test)]\nmod t { mod helpers; }\n", "src/domain/t/helpers.rs": "use std::fs;\n" }, []],
  "a delivered module called tests": [{ [M]: "pub mod a;\npub mod tests;\n", "src/domain/tests/mod.rs": "use std::fs;\n" }, [`${STD} domain/tests/mod.rs:1`]],
  "a tests directory nothing declares": [{ "src/domain/tests/x.rs": "use std::fs;\n" }, [`${STD} domain/tests/x.rs:1`]],
  "declared for the tests and for the build": [{ [M]: "pub mod a;\n#[cfg(test)]\n#[path = \"z.rs\"]\nmod t;\nmod z;\n", "src/domain/z.rs": "use std::fs;\n" }, [`${STD} domain/z.rs:1`]],
  "the package's own tests": [{ "tests/it.rs": "mod common;\nuse std::process::Command;\n", "tests/common/mod.rs": "use std::process::Command;\n" }, []],
  "borrowed by one of them": [{ "tests/it.rs": "#[path = \"../src/domain/a.rs\"]\nmod a;\n", [A]: "use std::fs;\nuse crate::domain::a;\n" }, [`${STD} domain/a.rs:1`]],
}));

test("F6, F7: a macro has one answer: bare, by its std path, through a prelude", () => {
  for (const [name, check] of Object.entries({ env: "environment", option_env: "environment", println: STD, print: STD, eprintln: STD, eprint: STD, dbg: STD, include_str: STD, include_bytes: STD, thread_local: STD })) {
    for (const src of [`fn f() { ${name}!("x"); }`, `fn f() { std::${name}!("x"); }`, `fn f() { std::prelude::v1::${name}!("x"); }`, `use std::prelude::v1::${name};\nfn f() { ${name}!("x"); }`,
      `use std::${name === "env" ? "prelude::v1::env" : name} as other;\nfn f() { other!("x"); }`]) holds({ [src]: [`${src}\n`, [`${check} domain/a.rs:1`]] });
  }
  holds({
    "a prelude keeps its types, its functions and its value macros": ["use std::prelude::v1::*;\nuse core::prelude::rust_2021::{drop, Vec};\nfn f() { std::prelude::v1::assert!(true); std::prelude::v1::drop(1); }\n", []],
    "a prelude under another name": ["use std::prelude::v1 as p;\nfn f() { p::env!(\"HOME\"); }\n", ["environment domain/a.rs:2"]],
    "the file's own macro": ["macro_rules! println { () => {} }\nfn f() { println!() }\n", []],
    "a macro of the core": [{ "src/lib.rs": "#[macro_use]\nmod domain;\n", [M]: "macro_rules! dbg { () => {} }\npub mod a;\n", [A]: "fn f() { dbg!() }\n" }, []],
    "a macro of another module": [{ "src/lib.rs": "#[macro_use]\nmod adapters;\nmod domain;\n", "src/adapters/mod.rs": "macro_rules! call { () => { $crate::x() } }\n", [A]: "fn f() { call!() }\n" }, [`${OUT} domain/a.rs:1`]],
    "a macro nobody delivered defines": ["fn f() { lazy!() }\n", [], OPEN_CRATE],
    "documentation read from a file": ["#![doc = include_str!(\"../../README.md\")]\n#[cfg_attr(docsrs, doc = include_str!(\"x.md\"))]\n#[doc = std::include_str!(\"x.md\")]\nfn f() {}\n", []],
    "no macro call": ["fn f(env: u8, dbg: u8) -> bool { env != dbg }\n", []],
    "a test": ["#[test]\nfn t() { println!() }\n", []],
    "extern crate": ["extern crate openssl_sys;\nextern crate alloc;\nextern crate self as me;\n#[cfg(test)]\nextern crate rand;\n", ["core-import-package domain/a.rs:1"]],
  });
  assert.match(probe({ [A]: "pub const V: &str = std::env!(\"CARGO_PKG_VERSION\");\n" }).findings[0].message, /^reads the environment of the build \(`std::env!`\)/);
  assert.match(probe({ [A]: "pub fn f() { std::env::var(\"X\"); }\n" }).findings[0].message, /^reads the process environment/);
});

test("F8: a bare `use` of a module is judged by what the file reaches through it", () => {
  const time = "use std::time;\nfn g() { time::Duration::from_secs(1); }\n";
  holds({
    "a value": [time, []],
    "with self": ["use std::time::{self, Duration};\nfn g(d: Duration) { time::Duration::from_secs(1); }\n", []],
    "under another name": ["use std::sync as s;\nuse s::Weak;\nfn g(a: s::Arc<u8>, b: Weak<u8>) {}\n", []],
    "a clock": [`${time}fn h() { time::Instant::now(); }\n`, [`${STD} domain/a.rs:3`]],
    "never named": ["use std::time;\n", [`${STD} domain/a.rs:1`]],
    "handed on": [`pub ${time}`, [`${STD} domain/a.rs:1`]],
    "named in a macro definition": [`${time}macro_rules! now { () => { time::Instant::now() } }\n`, [`${STD} domain/a.rs:1`], "macro_rules!"],
    "renamed twice": [`${time}use time as t;\nfn h() { t::Instant::now(); }\n`, [`${STD} domain/a.rs:4`]],
    "from an inline module": [`${time}mod x { fn h() { super::time::Instant::now(); } }\n`, [`${STD} domain/a.rs:3`]],
    "through its glob": [`${time}mod x { use super::*;\n fn h() { time::Instant::now(); } }\n`, [`${STD} domain/a.rs:4`]],
    "from another file": [{ [M]: `pub mod a;\n${time}`, [A]: "fn h() { super::time::Instant::now(); }\n" }, [`${STD} domain/a.rs:1`]],
    "imported by another file": [{ [M]: `pub mod a;\n${time}`, [A]: "use super::time;\nfn h() { time::Instant::now(); }\n" }, [`${STD} domain/a.rs:2`]],
    "through a glob in another file": [{ [M]: `pub mod a;\n${time}`, [A]: "use super::*;\nfn h() { time::Instant::now(); }\n" }, [], OPEN_CRATE],
    "std renamed above": [{ [M]: "pub mod a;\nuse std as s;\n", [A]: "fn h() { super::s::fs::read(\"x\"); }\n" }, [`${STD} domain/a.rs:1`]],
    "std renamed in capitals": ["use std as S;\nfn h() { S::fs::read(\"x\"); }\n", [`${STD} domain/a.rs:2`]],
    "the crate renamed above": [{ [M]: "pub mod a;\nuse crate as c;\n", [A]: "fn h() { super::c::adapters::go(); }\n" }, [`${OUT} domain/a.rs:1`]],
  });
});

test("F9: a row naming an item allows that item and no more; a row naming a module allows the module", () => {
  const cases = [
    [["std::path::PathBuf"], "use std::path::PathBuf;\nfn f(p: std::path::PathBuf) { std::path::PathBuf::from(\"x\"); }\n", []],
    [["std::path::PathBuf"], "use std::path::{Path, PathBuf};\n", [`${STD} domain/a.rs:1`]],
    [["std::path::PathBuf"], "use std::path::*;\n", [`${STD} domain/a.rs:1`]],
    [["std::path::PathBuf", "core::path::Path"], "use std::path::{Path, PathBuf};\n", []],
    [["std::path"], "use std::path::{Path, PathBuf};\nuse std::path::*;\npub use std::path;\n", []],
    [["std::net::SocketAddr"], "use std::net::SocketAddr;\nfn f() { std::net::TcpStream::connect(\"x\"); }\n", ["network domain/a.rs:2"]],
    [["std::net"], "use std::net::TcpStream;\n", []],
    [["std::env!"], "const V: &str = env!(\"V\");\nfn f() { std::env::var(\"X\"); }\n", ["environment domain/a.rs:2"]],
    [["std::println"], "fn f() { println!(); std::println!(); eprintln!(); }\n", [`${STD} domain/a.rs:1`]],
    [["std"], "use std::fs;\n", [`${STD} domain/a.rs:1`]],
    [["serde::Serialize"], "use serde::{de::Visitor, Serialize};\n", ["core-import-package domain/a.rs:1"]],
    [["serde"], "use serde::{de::Visitor, Serialize};\n", []],
    [["tokio::sync"], "use tokio::sync::Mutex;\nfn f() { tokio::net::TcpStream::connect(\"x\"); }\n", ["network domain/a.rs:2"]],
  ];
  for (const [rows, src, expected] of cases) holds({ [`${rows} on ${src}`]: [{ [A]: src, ...allows(...rows) }, expected] });
});

test("N1, N7: an address is a value, what resolves a name is not; Cargo's target/ is build output", () => holds({
  "addresses": ["use std::net::{IpAddr, Ipv4Addr};\nuse core::net::Ipv6Addr;\nfn f() { std::net::IpAddr::from([1, 2, 3, 4]); }\n", []],
  "a resolver": ["use std::net::{IpAddr, ToSocketAddrs};\n", ["network domain/a.rs:1"]],
  "target beside Cargo.toml": [{ "target/debug/build/x/out/gen.rs": "use std::process::Command;\n" }, []],
  "a module called target": [{ "src/target/mod.rs": "use std::process::Command;\n" }, ["process-execution target/mod.rs:1"]],
}));

test("N3: a name a derive or an attribute macro can make is disclosed; the boundary is still judged", () => {
  const two = (b, a) => ({ [M]: "pub mod a;\npub mod b;\n", "src/domain/b.rs": b, [A]: a });
  holds({
    "a derive": [two("#[derive(Clone, Builder)]\npub struct Config;\n", "use crate::domain::b::{Config, ConfigBuilder};\n"), [], OPEN_USE],
    "an attribute macro": [two("#[automock]\npub trait Port {}\n", "use crate::domain::b::MockPort;\n"), [], OPEN_USE],
    "the language's derives": [two("#[derive(Clone, Debug)]\n#[must_use]\npub struct Config;\n", "use crate::domain::b::ConfigBuilder;\n"), ["import-not-exported domain/a.rs:1"]],
    "derives that write impls only": [two("use serde::Serialize;\n#[cfg_attr(feature = \"s\", derive(Serialize), serde(rename = \"c\"))]\npub struct Config;\n", "use crate::domain::b::Gone;\n"),
      ["core-import-package domain/b.rs:1", "import-not-exported domain/a.rs:1"]],
    "a private name": [two("#[derive(Builder)]\nstruct Config;\n", "use crate::domain::b::Config;\n"), ["import-not-exported domain/a.rs:1"]],
    "outside the core": [{ "src/adapters/mod.rs": "#[derive(Builder)]\npub struct Config;\n", [A]: "use crate::adapters::ConfigBuilder;\n" }, [`${OUT} domain/a.rs:1`]],
  });
});

test("N4: what a test-only attribute covers ends where its item, field or arm does", () => holds({
  "a comma in generics": ["pub struct S {\n #[cfg(test)] pub m: HashMap<u8, std::sync::Mutex<u8>>,\n pub n: std::sync::RwLock<u8>,\n}\n", [`${STD} domain/a.rs:3`]],
  "the same, alone": ["pub struct S {\n #[cfg(test)] pub m: HashMap<u8, std::sync::Mutex<u8>>,\n}\n", []],
  "a function type": ["pub struct S {\n #[cfg(test)] m: Box<dyn Fn(u8, u8) -> std::io::Result<()>>,\n n: std::io::Error,\n}\n", [`${STD} domain/a.rs:3`]],
  "a field called union": ["pub struct S {\n #[cfg(test)] union: u8,\n n: std::sync::RwLock<u8>,\n}\n", [`${STD} domain/a.rs:3`]],
  "a comparison": ["fn f() { match x {\n #[cfg(test)] A => a < b,\n B if c > d => std::fs::read(1),\n _ => {} } }\n", [`${STD} domain/a.rs:3`]],
  "a pattern in braces": ["fn f() { match x {\n #[cfg(test)] A { y } => std::fs::read(1),\n _ => {} } }\n", []],
}));

test("N5: code a feature can bring into a build is judged", () => holds({
  "any(test, feature)": ["#[cfg(any(test, feature = \"testing\"))]\nmod t { use std::fs; }\n", [`${STD} domain/a.rs:2`], "cfg feature-gated"],
}));

test("N6: a literal `#[path]` is read, wins over the ordinary place, and is red when it leaves the core", () => {
  const path = "#[path = \"../adapters/raw.rs\"]\nmod raw;\n";
  holds({
    "with a decoy": [{ [M]: `pub mod a;\n${path}`, "src/domain/raw.rs": "pub fn connect() {}\n", [A]: "use super::raw::connect;\n" }, [`${OUT} domain/a.rs:1`, `${OUT} domain/mod.rs:3`]],
    "never used": [{ [M]: `pub mod a;\n${path}` }, [`${OUT} domain/mod.rs:3`]],
    "under a cfg_attr": [{ [M]: "pub mod a;\n#[cfg_attr(unix, path = \"../adapters/raw.rs\")]\nmod raw;\n", "src/domain/raw.rs": "" }, [`${OUT} domain/mod.rs:3`]],
    "under a cfg_attr of the tests": [{ [M]: "pub mod a;\n#[cfg_attr(test, path = \"../adapters/raw.rs\")]\nmod raw;\n", "src/domain/raw.rs": "" }, []],
    "outside the project": [{ [M]: "pub mod a;\n#[path = \"../../../x.rs\"]\nmod raw;\n" }, [`${OUT} domain/mod.rs:3`]],
    "in an inline module": [{ [M]: "pub mod a;\nmod x {\n #[path = \"../../adapters/raw.rs\"]\n mod raw;\n}\n" }, [`${OUT} domain/mod.rs:4`]],
    "for the tests": [{ [M]: `pub mod a;\n#[cfg(test)]\n${path}` }, []],
    "inside the core": [{ [M]: "pub mod a;\n#[path = \"other/file.rs\"]\nmod raw;\nstruct Mine;\n", "src/domain/other/file.rs": "use super::Mine;\npub fn connect() {}\n", [A]: "use super::raw::connect;\n" }, []],
  });
  // `mod x;` alone names both sides of a crate root: disclosed, and what is used of it is judged.
  const root = { "runward/territory.md": core("src/domain/**", "src/lib.rs") };
  holds({
    "declared only": [root, [], "declare a module whose file is outside the core"],
    "declared and used": [{ ...root, "src/lib.rs": "pub mod domain;\npub mod adapters;\npub fn f() { adapters::go() }\n" }, [`${OUT} lib.rs:3`]],
  });
});

test("N8: a 2015 `use` starts at the crate root; without an edition it is disclosed; from 2018 it is a crate", () => {
  const two = { [M]: "pub mod a;\npub mod b;\n", "src/domain/b.rs": "pub struct Y;\n", [A]: "use domain::b::Y;\nuse serde::X;\nuse adapters::go;\n" };
  const serde = "core-import-package domain/a.rs:2";
  holds({
    "2015": [{ ...two, "Cargo.toml": "[package]\nname = \"p\"\n" }, [serde, `${OUT} domain/a.rs:3`]],
    "the workspace's": [{ ...two, "Cargo.toml": "[package]\nname = \"p\"\nedition.workspace = true\n" }, [serde], OPEN_CRATE],
    "2021": [two, ["core-import-package domain/a.rs:1", serde, "core-import-package domain/a.rs:3"]],
  });
});

test("paths the reading used to miss beside those: attribute strings, unnamed derives, raw names, binaries", () => holds({
  "a path in an attribute's string": ["pub struct S {\n #[serde(with = \"crate::adapters::raw\")] a: u8,\n}\n", [], "written as text in an attribute"],
  "a derive nothing names": ["#[derive(Serialize)]\npub struct S;\n", [], OPEN_CRATE],
  "raw identifiers": ["use r#std::fs;\nuse crate::r#adapters::go;\n", [`${STD} domain/a.rs:1`, `${OUT} domain/a.rs:2`]],
  "a crate named like a module elsewhere in the file": ["mod x { mod serde {} }\nfn f() { serde::go() }\n", ["core-import-package domain/a.rs:2"]],
  "a binary's own modules": [{ "src/bin/tool.rs": "mod model;\nuse crate::model::X;\n", "src/bin/model.rs": "pub struct X;\n", "runward/territory.md": core("src/**") }, []],
}));

test("an attribute's string that names the file's own items discloses nothing", () => {
  const r = probe({ [A]: "pub struct S {\n #[serde(default = \"Kind::new\")] a: u8,\n #[serde(default = \"self::x\")] b: u8,\n #[doc = \"crate::adapters::x\"] c: u8,\n}\nfn x() -> u8 { 1 }\n" });
  assert.ok(!discloses(r, "written as text in an attribute"), JSON.stringify(r.notAnalyzed));
});

// ── The final review of 2026-12-28 (ADR-0134): the defects of the rewrite itself ─────────────────────────────

const NET = "network", UNREAD = "past the bound of this reading";
const fnUses = (n, body) => Array.from({ length: n }, (_, i) => body(i)).join("\n") + "\n";

test("B1: the same `use` in many functions is one name, read once", () => holds({
  "a crate and its macro": [fnUses(5, (i) => `pub fn f${i}() -> anyhow::Error { use anyhow::anyhow; anyhow!("x") }`), [1, 2, 3, 4, 5].map((n) => `core-import-package domain/a.rs:${n}`)],
  "a module of std": [`${fnUses(19, (i) => `fn f${i}() { use std::fmt; }`)}use fmt::Debug;\n`, []],
  "a module left out": [`${fnUses(19, (i) => `fn f${i}() { use std::io; }`)}use io::Read;\nfn g() { io::stdin(); }\n`, [`${STD} domain/a.rs:20`]],
  "one name per `cfg`, each followed": ["#[cfg(a)]\nuse std::fs as x;\n#[cfg(b)]\nuse std::fmt as x;\nfn f() { x::read(1); }\n", [`${STD} domain/a.rs:5`]],
  "an outer name renamed by an inner one, both followed": ["use std as s;\nfn f() { use s::fs as s; s::read(1); }\n", [`${STD} domain/a.rs:2`, `${STD} domain/a.rs:2`]],
}));

test("B1: names that lead to each other in every order leave the path open, and disclosed", () => {
  const r = probe({ [A]: `${fnUses(12, (i) => `fn f${i}() { use x::a${i} as x; }`)}fn g() { x::y(); }\n` });
  assert.ok(discloses(r, OPEN_CRATE), JSON.stringify(r.notAnalyzed));
  // A chain of renames longer than what is followed: the file it goes through is judged, the rest disclosed.
  const long = probe({ "src/adapters/mod.rs": `${fnUses(200, (i) => `pub use self::n${i + 1} as n${i};`)}pub use std::fs as n200;\n`, [A]: "fn f() { crate::adapters::n0::read(1); }\n" });
  assert.deepEqual(long.findings.map((f) => f.check), [OUT]);
  assert.ok(discloses(long, OPEN_LOCAL), JSON.stringify(long.notAnalyzed));
  // Two modules that re-export each other's name under several `cfg`.
  const twice = (m) => fnUses(5, (i) => `#[cfg(f${i})]\npub use super::${m}::x;`);
  holds({ "a loop of re-exports": [{ [M]: "pub mod a;\npub mod b;\npub mod c;\n", "src/domain/b.rs": twice("c"), "src/domain/c.rs": twice("b"), [A]: "fn f() { super::b::x::y(); }\n" }, []] });
});

test("B2: a macro called right after a `:` is a call; only `::` makes it the end of a path", () => {
  for (const [name, check] of Object.entries({ env: "environment", println: STD, dbg: STD, include_str: STD, include_bytes: STD })) {
    for (const colon of [": ", ":", ":\t", " : "]) holds({ [`${name} after "${colon}"`]: [`fn f() { S { v${colon}${name}!("x") } }\n`, [`${check} domain/a.rs:1`]] });
  }
  holds({
    "a macro of an adapter": [{ "src/adapters/mod.rs": "#[macro_export]\nmacro_rules! theirs { () => {} }\n", [A]: "fn f() { S { v: theirs!() } }\n" }, [`${OUT} domain/a.rs:1`]],
    "an included file": ["fn f() { S { v:include!(\"../adapters/raw.rs\") } }\n", [`${OUT} domain/a.rs:1`], INCLUDED],
    "the end of a path of another crate": [{ [A]: "fn f() { log::\n println!(1); }\n", ...allows("log") }, []],
    "a value": ["fn f() { S { v: format!(\"x\"), w: vec![1] } }\n", []],
  });
});

test("S1: a `use` hides a standard macro only when it can name one, and a crate only when it can name a module", () => {
  const beside = (declared, a, more = {}) => ({ [M]: `pub mod a;\n${declared}\n`, [A]: a, ...more });
  const env = "use super::env;\nfn f() { env!(\"HOME\"); }\n";
  holds({
    "a module": [beside("pub mod env;", env, { "src/domain/env.rs": "" }), ["environment domain/a.rs:2"]],
    "an inline module": [beside("pub mod env { pub fn x() {} }", env), ["environment domain/a.rs:2"]],
    "a function": [beside("pub fn env() {}", env), ["environment domain/a.rs:2"]],
    "a macro handed on": [beside("macro_rules! env { () => {} }\npub(crate) use env;", env), []],
    "a module and a macro of one name": [beside("macro_rules! env { () => {} }\npub(crate) use env;\npub mod env {}", env), []],
    "a name a glob can bring": [beside("pub use crate::domain::b::*;\npub mod b;", env, { "src/domain/b.rs": "" }), [], OPEN_USE],
    "a function named like a crate": [beside("pub fn reqwest() {}", "use super::reqwest;\nfn f() { reqwest(); reqwest::get(1); }\n"), [`${NET} domain/a.rs:2`]],
    "a module named like a crate": [beside("pub mod reqwest { pub fn get() {} }", "use super::reqwest;\nfn f() { reqwest::get(); }\n"), []],
  });
});

test("S2: a path right after `->`, `=>`, `>` or `)` starts there, unless it goes on after generics", () => holds({
  "a return type": ["fn f()->::std::fs::File { x }\n", [`${STD} domain/a.rs:1`]],
  "a match arm": ["fn f() { match x { true=>::std::fs::read(\"x\"), _ => {} } }\n", [`${STD} domain/a.rs:1`]],
  "after impl<T>": ["impl<T: A<B>>::serde::Serialize for S<T> {}\n", ["core-import-package domain/a.rs:1"]],
  "a public field": ["pub struct S(pub(crate)::std::fs::File);\n", [`${STD} domain/a.rs:1`]],
  "after an attribute": ["fn f() { #[allow(x)]::std::fs::read(1); }\n", [`${STD} domain/a.rs:1`]],
  "after generics": ["fn f() { <T as X>::Out::new(); Vec::<u8>::a::b(); <F as Fn() -> u8>::a::b(); }\n", []],
}));

test("S3: an identifier can hold any letter, composed or not", () => {
  const named = { [M]: "pub mod a;\npub mod qualité;\npub mod évènement;\n", "src/domain/qualité.rs": "pub fn évaluer() {}\npub struct Référence;\nmacro_rules! évite { () => {} }\n", "src/domain/évènement.rs": "pub struct Reçu;\npub enum État { Ouvert }\n" };
  holds({
    "imported": [{ ...named, [A]: "use super::qualité::{évaluer, Référence};\nuse super::e\u0301ve\u0300nement::État::*;\n" }, []],
    "in full": [{ ...named, [A]: "use super::évènement;\nfn f(r: évènement::Reçu) { crate::domain::évènement::Reçu; État::new(); }\n" }, []],
    "a name the module does not declare": [{ ...named, [A]: "use super::qualité::évalue;\n" }, ["import-not-exported domain/a.rs:1"]],
    "a keyword inside a name": ["pub struct Note { pub réuse: u8, pub b: std::fs::File }\nfn émod() {}\n", [`${STD} domain/a.rs:1`]],
    "a field a test alone has": ["pub struct N {\n #[cfg(test)] é: Vec<Élan<u8>>,\n n: std::fs::File,\n}\n", [`${STD} domain/a.rs:3`]],
    "a blank only Rust knows": ["\ufeffuse\u200estd\u2028::fs;\n", [`${STD} domain/a.rs:1`]],
  });
  assert.deepEqual(readRust("src/lib.rs", "#[test]\nfn évalue() {}\n", ctxFor()).tests.map((t) => t.name), ["évalue"]);
});

test("N1, N5, N6: a macro hides no crate; one answer per macro; one finding per crate that opens the network", () => {
  holds({
    "a macro named like a crate": ["macro_rules! reqwest { () => {} }\nfn f() { reqwest!(); reqwest::get(1); }\n", [`${NET} domain/a.rs:2`]],
    "a macro handed on": ["macro_rules! mine { () => {} }\npub(crate) use mine;\n", []],
    "in full": ["fn f() { reqwest::get(1); }\n", [`${NET} domain/a.rs:1`]],
    "a row for the network is no row for the crate": [{ [A]: "use reqwest::Client;\n", "runward/analysis.md": "# Analysis\n\n## Allowed capabilities\n\n| Path | Capability | Why |\n|---|---|---|\n| `src/domain/a.rs` | network | a reason a reviewer can read |\n" }, ["core-import-package domain/a.rs:1"]],
  });
  for (const name of ["assert", "assert_eq", "assert_ne", "assert_matches", "cfg", "column", "compile_error", "concat", "concat_bytes", "concat_idents", "debug_assert", "debug_assert_eq",
    "debug_assert_ne", "debug_assert_matches", "file", "format", "format_args", "line", "matches", "module_path", "panic", "stringify", "todo", "try", "unimplemented", "unreachable", "vec", "write", "writeln"]) {
    holds({ [name]: [`fn f() { r#${name}!(1); std::${name}!(1); core::${name}!(1); }\nuse std::${name};\n`, name === "panic" ? [`${STD} domain/a.rs:2`] : []] });
  }
});

test("N2: a file a test target borrows from the sources is what the build makes of it", () => holds({
  "declared by a macro": [{ [M]: "make!(a);\n", "tests/it.rs": "#[path = \"../src/domain/a.rs\"]\nmod a;\n", [A]: "use std::fs;\n" }, [`${STD} domain/a.rs:1`]],
  "a helper beside the tests": [{ "tests/it.rs": "#[path = \"../testing/run.rs\"]\nmod run;\n", "testing/run.rs": "use std::process::Command;\n" }, []],
  "a test file placed by its module": [{ [M]: "pub mod a;\n#[cfg(test)]\n#[path = \"a_tests.rs\"]\nmod t;\n", "src/domain/a_tests.rs": "use std::fs;\n" }, []],
}));

test("N3: a `use` with no `;` is a macro's own word: disclosed, and the code after it is read", () => holds({
  "in braces": ["m!{ use foo }\nfn f() { std::fs::read(1); }\n", [`${STD} domain/a.rs:2`], OPEN_CRATE],
  "in parentheses, at the end": ["m!(use reqwest::get)", [], OPEN_CRATE],
  "before an arrow": ["m!{ use foo => x; }\nuse std::fs;\n", [`${STD} domain/a.rs:2`], OPEN_CRATE],
  "with its `;`": ["cfg_if! { if #[cfg(unix)] { use std::fs; } }\n", [`${STD} domain/a.rs:1`]],
}));

test("N4: hostile text is read or disclosed, in a time that follows its length", () => {
  const many = (s, n = 50_000) => s.repeat(n), each = (f, n) => Array.from({ length: n }, (_, i) => f(i)).join("");
  const cases = {
    "a predicate nested 5,000 deep": `#[cfg(${many("all(", 5000)}test${many(")", 5000)})]\nuse std::fs;`,
    "comparisons after a test attribute": `#[cfg(test)] a${many("< ")}`,
    "generics nested after one": `#[cfg(test)] a: ${many("A<")}u8${many(">")},`,
    "attributes never closed": many("#[a("),
    "test attributes in a row": many("#[test]"),
    "inner test attributes": many("{#![cfg(test)]}"),
    "cfg_attr nested": `#[${many("cfg_attr(a, ", 20_000)}b${many(")", 20_000)}]`,
    "a long blank inside a path": `use a${many(" ", 900_000)}::b;`,
    "one `use` per function": each((i) => `fn f${i}() { use std::fmt; fmt::Debug; }`, 20_000),
    "functions": each((i) => `pub fn f${i}() {}`, 40_000),
    "public re-exports": each((i) => `pub use a::b${i};`, 40_000),
    "paths by `#[path]`": each((i) => `#[path = "a${i}.rs"] mod m${i};`, 25_000),
  };
  for (const [what, src] of Object.entries(cases)) {
    const from = performance.now();
    readRust("src/lib.rs", src, ctxFor());
    assert.ok(performance.now() - from < 8000, `${what}: ${Math.round(performance.now() - from)} ms`); // work that grows with the square of the length takes minutes
  }
  const deep = `use std::fs;\n${each((i) => `mod m${i} {`, 1000)}${many("}", 1000)}`;
  const r = probe({ [M]: "pub mod a;\npub mod b;\n", [A]: deep, "src/domain/b.rs": "use std::fs;\nuse super::a::x;\n" });
  assert.deepEqual(r.findings.map((f) => f.path), ["src/domain/b.rs"], "the other files are judged");
  assert.deepEqual(r.notAnalyzed.find((n) => n.what.includes(UNREAD))?.examples, [A], JSON.stringify(r.notAnalyzed));
  // Two files that include each other: which module is above has no end.
  holds({ "an include loop": [{ [A]: "include!(\"b.rs\");\nuse super::x;\n", "src/domain/b.rs": "include!(\"a.rs\");\nuse super::x;\n" }, ["import-not-exported domain/a.rs:2", "import-not-exported domain/b.rs:2"]] });
});
