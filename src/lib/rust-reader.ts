/**
 * ADR-0133: the Rust language plugin, the first non-JavaScript inhabitant of the language-neutral
 * analyzer seam.
 *
 * A hand-written, deterministic, offline reading of Rust source text at rest. No tree-sitter, no
 * dependency, nothing runs (ADR-0054 / `ANALYSIS_NON_SCOPE`). It reads what the families need of a
 * Rust file: the exported symbols (`pub` items), the imports (`use` declarations), the test cases
 * (`#[test]` functions), the capability signals (`std::net`, `std::process`, `std::env`), and the
 * identifiers present as code. It is deliberately narrower than the language on day one, as ADR-0133
 * accepts: `#[cfg(...)]` feature-gated items (beyond `#[cfg(test)]`, which is read) and crate
 * workspaces are not settled, and a file that holds them is disclosed as not wholly read rather than
 * silently treated as read.
 *
 * The reader is pinned here: the module model it settles is a flat `src/` crate whose root is
 * `src/lib.rs` (else `src/main.rs`), with file modules (`crate::a::b` resolves to `src/a/b.rs` or
 * `src/a/b/mod.rs`, `super::x` and `self::x` beside the importing file). Inline `mod x { … }` bodies,
 * `pub use …::*` globs and procedural macros are not followed.
 */

import type { LanguagePlugin, PluginCapability, PluginCapabilitySignal, PluginContext, PluginFile, PluginImport, PluginSymbol, PluginTest } from "./language-plugin.js";

/** The identifiers, in code order, are read once per file. */
const IDENT = /[A-Za-z_][A-Za-z0-9_]*/g;

/** A word boundary that never splits an identifier: `use` opens a use declaration. */
const USE_OPEN = /(?<![A-Za-z0-9_])use(?![A-Za-z0-9_])/g;
const TEST_OPEN = /(?<![A-Za-z0-9_])#\[\s*test(?:\s*\([^)]*\))?\s*\]/g;
const CFG_OPEN = /#\[\s*cfg\s*\(/g;
const CFG_TEST_ONLY = /#\[\s*cfg\s*\(\s*test\s*\)\s*\]/g;

/** The masked Rust text: comments, string contents and character literals blanked, every offset and
 *  line kept. A brace inside a string never closes a block, a `use` inside a comment imports nothing. */
export interface MaskedRust {
  code: string;
  lineStarts: number[];
}

const isIdentStart = (c: string): boolean => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_";
const isIdentCode = (c: string): boolean => isIdentStart(c) || (c >= "0" && c <= "9");
const isSpace = (c: string | undefined): boolean => c === " " || c === "\t" || c === "\n" || c === "\r";

export function maskRust(src: string): MaskedRust {
  const n = src.length;
  const out = src.split("");
  const lineStarts = [0];
  const blank = (a: number, b: number): void => {
    for (let k = a; k < b; k++) { const ch = out[k]; if (ch !== "\n" && ch !== "\r") out[k] = " "; }
  };
  let k = 0;
  while (k < n) {
    const c = out[k];
    if (c === "\n") { lineStarts.push(k + 1); k++; continue; }
    if (c === "/" && out[k + 1] === "/") { const e = out.indexOf("\n", k); blank(k, e === -1 ? n : e); k = e === -1 ? n : e; continue; }
    if (c === "/" && out[k + 1] === "*") {
      // Block comments nest in Rust.
      let depth = 0, j = k;
      while (j < n - 1) {
        if (out[j] === "/" && out[j + 1] === "*") { depth++; j += 2; }
        else if (out[j] === "*" && out[j + 1] === "/") { depth--; j += 2; if (depth === 0) break; }
        else { if (out[j] === "\n") lineStarts.push(j + 1); j++; }
      }
      blank(k, Math.min(j, n)); k = j; continue;
    }
    if (c === "r" && out[k + 1] === "#") {
      // Raw string r#"…"#, r##"…"##.
      let j = k + 1, hashes = 0;
      while (out[j] === "#") { hashes++; j++; }
      if (out[j] === "\"") {
        const close = "\"".concat("#".repeat(hashes));
        const e = src.indexOf(close, j + 1);
        const end = e === -1 ? n : e + close.length;
        blank(k, end); k = end; continue;
      }
    }
    if (c === "b" && out[k + 1] === "r") {
      // Byte raw string br"…", br#"…"#.
      let j = k + 2, hashes = 0;
      while (out[j] === "#") { hashes++; j++; }
      if (out[j] === "\"") {
        const close = "\"".concat("#".repeat(hashes));
        const e = src.indexOf(close, j + 1);
        const end = e === -1 ? n : e + close.length;
        blank(k, end); k = end; continue;
      }
    }
    if ((c === "r" || c === "b") && out[k + 1] === "\"") {
      // r"…" and b"…": same as a normal string for masking.
      blank(k, k + 2);
      let j = k + 2;
      while (j < n) {
        const ch = out[j];
        if (ch === "\\") { out[j] = " "; if (j + 1 < n) out[j + 1] = " "; j += 2; continue; }
        if (ch === "\"") { out[j] = " "; break; }
        if (ch === "\n") lineStarts.push(j + 1);
        out[j] = " "; j++;
      }
      k = j + 1; continue;
    }
    if (c === "\"") {
      out[k] = " ";
      let j = k + 1;
      while (j < n) {
        const ch = out[j];
        if (ch === "\\") { out[j] = " "; if (j + 1 < n) out[j + 1] = " "; j += 2; continue; }
        if (ch === "\"") { out[j] = " "; break; }
        if (ch === "\n") lineStarts.push(j + 1);
        out[j] = " "; j++;
      }
      k = j + 1; continue;
    }
    if (c === "'") {
      // A character literal `'x'`/`'\n'`; a lifetime `'a` is not one and is left as code.
      const two = out[k + 1], three = out[k + 2];
      if (two === "\\" && three !== undefined && out[k + 3] === "'") { out[k] = " "; out[k + 1] = " "; out[k + 2] = " "; out[k + 3] = " "; k += 4; continue; }
      if (two !== undefined && out[k + 2] === "'") { out[k] = " "; out[k + 1] = " "; out[k + 2] = " "; k += 3; continue; }
      k++; continue;
    }
    k++;
  }
  return { code: out.join(""), lineStarts };
}

function lineOf(lineStarts: number[], index: number): number {
  let lo = 0, hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= index) lo = mid; else hi = mid - 1;
  }
  return lo + 1;
}

const identAt = (code: string, at: number): string | null => {
  let k = at;
  while (k > 0 && isIdentCode(code[k - 1])) k--;
  let j = at;
  while (j < code.length && isIdentCode(code[j])) j++;
  return k === j ? null : code.slice(k, j);
};

/** The last `::`-separated path segment is the imported name; the prefix is the module. */
function splitPath(path: string): { module: string; name: string } {
  const i = path.lastIndexOf("::");
  if (i === -1) return { module: "", name: path };
  return { module: path.slice(0, i), name: path.slice(i + 2) };
}

const STD_CAPABILITY: Record<string, PluginCapability> = {
  "std::net": "network",
  "std::process": "process-execution",
  "std::env": "environment",
};

interface RustUse {
  spec: string;
  names: string[];
  glob: boolean;
  line: number;
  pub: boolean;
}

/** Read the `use` declarations of a masked Rust file. `use a::b::{c, d};` imports c and d from a::b;
 *  `use a::b::c;` imports c from a::b; `use a::b::*;` is a glob (no names, a re-export if pub). */
function readUses(code: string, lineStarts: number[]): RustUse[] {
  const out: RustUse[] = [];
  for (const m of code.matchAll(USE_OPEN)) {
    const start = m.index!;
    const line = lineOf(lineStarts, start);
    // A `use` reached through `pub use` re-exports its names; a plain `use` does not.
    let p = start;
    while (p > 0 && isSpace(code[p - 1])) p--;
    const word = identAt(code, p);
    const pub = word === "pub";
    let k = m.index! + 3;
    while (k < code.length && isSpace(code[k])) k++;
    // Skip a visibility like `pub(crate)`, `pub(super)`.
    if (code[k] === "(") { const close = code.indexOf(")", k); if (close !== -1) k = close + 1; }
    // Read the path until `{`, `*`, `;`, `as`, or end of line.
    let path = "";
    while (k < code.length) {
      const ch = code[k];
      if (ch === ";" || ch === "{" || ch === "*") break;
      if (ch === "\n" || ch === "\r") { path = ""; break; }
      if (ch === " " || ch === "\t") { k++; continue; }
      const id = identAt(code, k);
      if (id === null) { path = ""; break; }
      if (id === "as") break;
      path += (path ? "::" : "") + id;
      k += id.length;
      while (k < code.length && isSpace(code[k])) k++;
      if (code[k] === ":" && code[k + 1] === ":") { k += 2; while (k < code.length && isSpace(code[k])) k++; continue; }
    }
    if (!path) continue;
    if (code[k] === "*") { out.push({ spec: path, names: [], glob: true, line, pub }); continue; }
    if (code[k] === "{") {
      let j = k + 1;
      const names: string[] = [];
      let depth = 1;
      let self = false;
      let item = "";
      while (j < code.length && depth > 0) {
        const ch = code[j];
        if (ch === "{") depth++;
        else if (ch === "}") { depth--; if (depth === 0) break; }
        else if (depth === 1 && (ch === "," || ch === "}")) {
          const t = item.trim();
          if (t === "self") self = true;
          else if (t) { const as = /\s+as\s+/.exec(t); names.push(as ? t.slice(0, as.index).trim() : t); }
          item = "";
        } else item += ch;
        j++;
      }
      if (self) names.push(splitPath(path).name);
      if (names.length) out.push({ spec: path, names, glob: false, line, pub });
      continue;
    }
    const { module, name } = splitPath(path);
    out.push({ spec: module || path, names: [name], glob: false, line, pub });
  }
  return out;
}

/** The `pub` items a file exports, and every module-level item with whether it is exported. */
function readSymbols(code: string): PluginSymbol[] {
  const out: PluginSymbol[] = [];
  const push = (name: string, exported: boolean): void => {
    if (name && !out.some((s) => s.name === name)) out.push({ name, exported });
  };
  // `pub fn name`, `pub struct Name`, `pub enum Name`, `pub trait Name`, `pub const NAME`,
  // `pub static NAME`, `pub type Name`, `pub mod name`, `pub use …` (the re-export's names).
  for (const m of code.matchAll(/(?<![A-Za-z0-9_])(pub(?:\s*\([^)]*\))?\s+)?(fn|struct|enum|trait|const|static|type|mod)\s+([A-Za-z_][A-Za-z0-9_]*)/g)) {
    const exported = m[1] !== undefined;
    push(m[3], exported);
  }
  // `impl Name … for Trait` is not an item; `use` names are handled by the imports.
  return out;
}

/** The `#[test] fn name` cases a file declares. */
function readTests(code: string, lineStarts: number[]): PluginTest[] {
  const out: PluginTest[] = [];
  for (const m of code.matchAll(TEST_OPEN)) {
    const after = m.index! + m[0].length;
    const k = code.indexOf("fn", after);
    if (k === -1) continue;
    const name = identAt(code, k + 2);
    if (!name) continue;
    out.push({ name, skipped: false, body: null, line: lineOf(lineStarts, m.index!) });
  }
  return out;
}

/** Whether the file holds `#[cfg(…)]` items beyond `#[cfg(test)]`, which this reader does not settle. */
function hasCfgGated(code: string): boolean {
  const onlyTest = code.replace(CFG_TEST_ONLY, "");
  return CFG_OPEN.test(onlyTest);
}

/** Resolve a `use` path's module to the project-relative file it names, or null. */
function resolveRust(ctx: PluginContext, fromRel: string, module: string): string | null {
  const dir = fromRel.slice(0, fromRel.lastIndexOf("/"));
  const crateRoot = (): string | null => {
    for (const probe of [`${dir}/lib.rs`, `${dir}/main.rs`]) if (ctx.exists(probe)) return dir;
    // A file one level below `src/`: the crate root is its directory.
    return null;
  };
  const root = crateRoot() ?? dir;
  const parts = module.split("::");
  let base: string | null;
  if (module === "crate" || parts[0] === "crate") {
    const rest = module === "crate" ? [] : parts.slice(1);
    base = `${root}${rest.map((p) => `/${p}`).join("")}`;
  } else if (module === "self" || parts[0] === "self") {
    const rest = parts.slice(1);
    base = `${dir}${rest.map((p) => `/${p}`).join("")}`;
  } else if (module === "super" || parts[0] === "super") {
    let up = dir;
    for (let i = 0; i < parts.length; i++) if (parts[i] === "super") up = up.slice(0, up.lastIndexOf("/") === -1 ? 0 : up.lastIndexOf("/"));
    const rest = parts.filter((p) => p !== "super");
    base = `${up}${rest.map((p) => `/${p}`).join("")}`;
  } else {
    return null; // an external crate or a path this reader does not resolve
  }
  if (!base) return null;
  for (const cand of [`${base}.rs`, `${base}/mod.rs`, `${base}/index.rs`]) if (ctx.exists(cand)) return cand;
  return null;
}

/** Classify and resolve one `use` into the import facts the families judge. */
function toImports(ctx: PluginContext, fromRel: string, u: RustUse): PluginImport[] {
  const line = u.line;
  const base: PluginImport = {
    spec: u.spec, target: null, candidates: [], names: u.names.map((n) => ({ name: n, type: false })), typeOnly: false, line, how: "static",
    kind: "package", module: u.spec.split("::")[0], capability: null, networkModule: false, externalLabel: "the external crate",
  };
  if (!u.spec) return [];
  const first = u.spec.split("::")[0];
  if (first === "std" || first === "core" || first === "alloc") {
    const module = u.spec;
    const cap = STD_CAPABILITY[module] ?? null;
    return [{
      ...base, kind: "builtin", module, capability: cap,
      externalLabel: first === "std" ? "the Rust standard library module" : "the Rust core library module",
    }];
  }
  if (first === "crate" || first === "self" || first === "super") {
    const target = resolveRust(ctx, fromRel, u.spec);
    return [{ ...base, kind: "relative", module: u.spec, target, candidates: target ? [target] : [] }];
  }
  // A bare name: an external crate (`use serde;`, `use serde::Deserialize;`).
  return [{ ...base, kind: "package", module: first }];
}

/** The capability signals a `use` of a standard-library capability opens, for a non-test file. */
function capabilitySignals(u: RustUse): PluginCapabilitySignal[] {
  const cap = STD_CAPABILITY[u.spec];
  if (!cap) return [];
  const label = cap === "network" ? "the network" : cap === "process-execution" ? "processes" : "the process environment";
  return [{ capability: cap, line: u.line, what: label, spec: u.spec, module: u.spec, how: "static" }];
}

export function readRust(rel: string, text: string, ctx: PluginContext): PluginFile {
  const m = maskRust(text);
  const uses = readUses(m.code, m.lineStarts);
  const imports = uses.flatMap((u) => toImports(ctx, rel, u));
  const symbols = readSymbols(m.code);
  // A `pub use` re-exports its names; a `pub use …::*` is a glob this reader cannot follow.
  let exportsOpen = false;
  const reExports: PluginFile["reExports"] = [];
  for (const u of uses) {
    if (!u.pub) continue;
    if (u.glob) { exportsOpen = true; continue; }
    for (const n of u.names) if (!symbols.some((s) => s.name === n)) symbols.push({ name: n, exported: true });
    reExports.push({ spec: u.spec, target: u.glob ? null : null });
  }
  const tests = readTests(m.code, m.lineStarts);
  const isTest = (rel.split("/").includes("tests")) || /(?:^|\/)tests\//.test(rel);
  const gated = hasCfgGated(m.code);
  const codeNames = new Set<string>();
  for (const k of m.code.matchAll(IDENT)) codeNames.add(k[0]);
  return {
    rel, text,
    symbols, reExports, declarations: [], exportsOpen, imports,
    capabilities: isTest ? [] : uses.flatMap(capabilitySignals),
    test: isTest, tests,
    codeNames,
    read: !gated, ...(gated ? { unread: "cfg feature-gated items" } : {}),
  };
}

export const rustPlugin: LanguagePlugin = {
  id: "rust",
  language: "Rust",
  sourceExtensions: [".rs"],
  configExtensions: [],
  isTest: (rel) => /(?:^|\/)tests\//.test(rel),
  read: readRust,
};
