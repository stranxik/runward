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
const OPEN_STD = "standard library paths written in full";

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
    assert.ok(!discloses(r, OPEN_CRATE) && !discloses(r, OPEN_STD), `${what}: ${JSON.stringify(r.notAnalyzed)}`);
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

test("a qualified path to another std module is disclosed for a core file only", () => {
  const src = "pub struct A;\nimpl std::fmt::Display for A {}\n";
  const r = inCoreFile(src);
  assert.deepEqual(r.findings, [], JSON.stringify(r.findings));
  assert.ok(discloses(r, OPEN_STD), JSON.stringify(r.notAnalyzed));
  const outside = delivery({ "runward/territory.md": core("code/other/**"), "code/src/lib.rs": src });
  assert.ok(!discloses(outside, OPEN_STD), JSON.stringify(outside.notAnalyzed));
});

test("an allowed import does not hide a qualified path the allowance does not cover", () => {
  const f = readRust("src/lib.rs", "use serde::de::Visitor;\npub fn f(){ serde::ser::go(); serde::ser::Error::new(); }\n", ctxFor());
  assert.deepEqual(f.imports.map((i) => [i.spec, i.qualified ?? false]), [["serde::de", false], ["serde::ser", true]]);
});
