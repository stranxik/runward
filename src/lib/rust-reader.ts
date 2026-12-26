/**
 * ADR-0133: the Rust language plugin, the first non-JavaScript inhabitant of the language-neutral
 * analyzer seam.
 *
 * A hand-written, deterministic, offline reading of Rust source text at rest. No tree-sitter, no
 * dependency, nothing runs (ADR-0054 / `ANALYSIS_NON_SCOPE`). It reads what the families need of a
 * Rust file: the exported symbols (`pub` items), the imports (`use` declarations and fully-qualified
 * `std::` paths), the test cases (`#[test]` functions), and the identifiers present as code. The
 * capability classification itself is NOT here: the reader supplies the module path of a builtin
 * import, and the shared capability family in `analyze.ts` judges it against the policy table.
 *
 * It is deliberately narrower than the language on day one, as ADR-0133 accepts, and every
 * construction it does not settle is disclosed as a `PluginGap` (never silently treated as read):
 * `#[cfg(…)]` feature-gated items beyond `#[cfg(test)]`, `macro_rules!` definitions, `extern` (FFI)
 * blocks, crate-relative imports and `mod` declarations it could not resolve, and inline production
 * modules whose exports and module scopes it does not follow.
 *
 * The module model it settles: a crate root whose `lib.rs` or `main.rs` sits under a `src/` (or any)
 * directory, with file modules (`crate::a::b` resolves to `<root>/a/b.rs` or `<root>/a/b/mod.rs`,
 * `super::x` to the parent module, `self::x` to the file's own module). `pub use …::*` globs set
 * `exportsOpen`; named `pub use` re-exports feed the exported names.
 */

import type { LanguagePlugin, PluginContext, PluginFile, PluginGap, PluginImport, PluginSymbol, PluginTest } from "./language-plugin.js";

/** The identifiers, in code order, are read once per file. */
const IDENT = /[A-Za-z_][A-Za-z0-9_]*/g;

/** A word boundary that never splits an identifier: `use` opens a use declaration. */
const USE_OPEN = /(?<![A-Za-z0-9_#])use(?![A-Za-z0-9_])/g;

/** `#[test]`, `#[tokio::test]`, `#[async_std::test]`, `#[rstest]`, each with optional arguments. */
const GENERATED_TEST = /#\[\s*(?:[\w]+::)*rstest\b/g;
const TEST_OPEN = /#\[\s*(?:[A-Za-z_][A-Za-z0-9_]*::)*test(?:\s*\([^)]*\))?\s*\]/g;

/** `#[cfg(test)]`, whose items the reader does read (they are tests). */
const CFG_TEST_ONLY = /#\[\s*cfg\s*\(\s*test\s*\)\s*\]/g;

/** A fully-qualified capability path in code (`std::net::TcpListener::bind(...)`). */
const FQ_STD = /(?<![A-Za-z0-9_])std\s*::\s*(net|process|env)\s*::/g;

/** The masked Rust text: comments, string contents and character literals blanked, every offset and
 *  line kept. A brace inside a string never closes a block, a `use` inside a comment imports nothing. */
export interface MaskedRust {
  code: string;
  lineStarts: number[];
}

const isIdentStart = (c: string): boolean => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_";
const isIdentCode = (c: string): boolean => isIdentStart(c) || (c >= "0" && c <= "9");
const isSpace = (c: string | undefined): boolean => c === " " || c === "\t" || c === "\n" || c === "\r";
/** A block comment can contain another block comment. */
function blockCommentEnd(src: string, start: number): number {
  let depth = 1;
  let i = start + 2;
  while (i < src.length) {
    if (src.startsWith("/*", i)) { depth++; i += 2; }
    else if (src.startsWith("*/", i)) {
      i += 2;
      if (--depth === 0) return i;
    } else i++;
  }
  return src.length;
}

function quotedStringEnd(src: string, open: number): number {
  let i = open + 1;
  while (i < src.length) {
    if (src[i] === '"') return i + 1;
    i += src[i] === "\\" ? 2 : 1;
  }
  return src.length;
}

export function maskRust(src: string): MaskedRust {
  const out = src.split("");
  const rawOpen = /(?:[bc]?r)(#*)"/y;
  const charLiteral = /b?'(?:[^'\\\r\n]|\\(?:u\{[0-9a-fA-F_]+\}|x[0-9a-fA-F]{2}|[^\r\n]))'/uy;
  let i = 0;
  while (i < src.length) {
    let end: number;
    if (src.startsWith("//", i)) {
      const newline = src.indexOf("\n", i);
      end = newline === -1 ? src.length : newline;
    } else if (src.startsWith("/*", i)) {
      end = blockCommentEnd(src, i);
    } else {
      rawOpen.lastIndex = i;
      const raw = isIdentCode(src[i - 1] ?? "") ? null : rawOpen.exec(src);
      if (raw) {
        const close = '"' + raw[1];
        const at = src.indexOf(close, rawOpen.lastIndex);
        end = at === -1 ? src.length : at + close.length;
      } else if (src[i] === '"') {
        end = quotedStringEnd(src, i);
      } else if ((src[i] === "b" || src[i] === "c") && src[i + 1] === '"') {
        end = quotedStringEnd(src, i + 1);
      } else {
        charLiteral.lastIndex = i;
        if (!charLiteral.test(src)) { i++; continue; }
        end = charLiteral.lastIndex;
      }
    }
    for (; i < end; i++) {
      if (src[i] !== "\r" && src[i] !== "\n") out[i] = " ";
    }
  }
  const lineStarts = [0];
  for (let i = src.indexOf("\n"); i !== -1; i = src.indexOf("\n", i + 1)) lineStarts.push(i + 1);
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

interface RustUse {
  path: string;
  alias?: string;
  line: number;
  exported: boolean;
}

/** Expand a use tree into full paths, retaining aliases for the enclosing module's export set. */
function useLeaves(tree: string): Array<{ path: string; alias?: string }> {
  const leaves: Array<{ path: string; alias?: string }> = [];
  const prefixes: string[] = [];
  let start = 0;
  let prefix = "";
  for (let i = 0; i <= tree.length; i++) {
    const ch = tree[i] ?? ",";
    if (ch !== "{" && ch !== "}" && ch !== ",") continue;
    const item = tree.slice(start, i).trim();
    start = i + 1;
    if (ch === "{") {
      prefixes.push(prefix);
      prefix += item.replace(/\s/g, "");
      continue;
    }
    if (item) {
      const [name, alias] = item.split(/\s+as\s+/);
      const leaf = name.replace(/\s/g, "");
      const path = leaf === "self" && prefix ? prefix.slice(0, -2) : (prefix + leaf).replace(/^::/, "");
      leaves.push({ path, alias });
    }
    if (ch === "}") prefix = prefixes.pop() ?? "";
  }
  return leaves;
}

/** All imports contribute boundary facts. Only a module-level public use declares an export. */
function readUses(code: string, lineStarts: number[]): RustUse[] {
  const out: RustUse[] = [];
  const tokens = /[{}]|(?<![A-Za-z0-9_#])use(?![A-Za-z0-9_])/g;
  let depth = 0;
  for (let m = tokens.exec(code); m; m = tokens.exec(code)) {
    if (m[0] === "{") { depth++; continue; }
    if (m[0] === "}") { depth--; continue; }
    const start = m.index;
    const end = code.indexOf(";", start + 3);
    if (end === -1) continue;
    const visibility = /\bpub(?:\s*\(\s*(?:crate|super|self|in\s+[\w:\s]+)\s*\))?\s*$/;
    const exported = depth === 0 && visibility.test(code.slice(Math.max(0, start - 512), start));
    for (const leaf of useLeaves(code.slice(start + 3, end))) {
      out.push({ ...leaf, line: lineOf(lineStarts, start), exported });
    }
    tokens.lastIndex = end + 1;
  }
  return out;
}

/** The `pub` items a file exports, and every module-level item with whether it is exported.
 *  Items inside `impl`, `mod`, `fn`, `struct` and `enum` bodies (any brace depth) are not exports. */
function readSymbols(code: string): PluginSymbol[] {
  const out: PluginSymbol[] = [];
  const push = (name: string, exported: boolean): void => {
    if (name && !out.some((s) => s.name === name)) out.push({ name, exported });
  };
  const n = code.length;
  const skipWs = (i: number): number => { while (i < n && isSpace(code[i])) i++; return i; };
  let depth = 0;
  let k = 0;
  while (k < n) {
    const ch = code[k];
    if (ch === "{") { depth++; k++; continue; }
    if (ch === "}") { if (depth > 0) depth--; k++; continue; }
    if (depth !== 0 || !isIdentStart(ch)) { k++; continue; }
    let i = k;
    let exported = false;
    if (code.startsWith("pub", i) && !isIdentCode(code[i + 3] ?? "")) {
      exported = true;
      i = skipWs(i + 3);
      if (code[i] === "(") {
        let d = 0, j = i;
        for (; j < n; j++) {
          if (code[j] === "(") d++;
          else if (code[j] === ")") { d--; if (d === 0) break; }
        }
        if (j >= n) { k++; continue; }
        i = skipWs(j + 1);
      }
    }
    // Modifiers before the item keyword: `const fn`, `async fn`, `unsafe fn`, `extern "C" fn`, `default fn`.
    for (;;) {
      let consumed = false;
      for (const mod of ["const", "async", "unsafe", "extern", "default"]) {
        if (code.startsWith(mod, i) && !isIdentCode(code[i + mod.length] ?? "")) {
          if (mod === "const") {
            const after = skipWs(i + mod.length);
            if (/^(?:(?:async|unsafe|extern|default)\s+)*fn\b/.test(code.slice(after, after + 80))) { i = after; consumed = true; break; }
            // else: `const` is the item keyword, handled below
          } else {
            i = skipWs(i + mod.length);
            consumed = true;
            break;
          }
        }
      }
      if (!consumed) break;
    }
    let kw = "";
    for (const candidate of ["fn", "struct", "enum", "trait", "const", "static", "type", "mod", "union"]) {
      if (code.startsWith(candidate, i) && !isIdentCode(code[i + candidate.length] ?? "")) { kw = candidate; break; }
    }
    if (!kw) { k++; continue; }
    const nameAt = skipWs(i + kw.length);
    const name = identAt(code, nameAt);
    if (name === null) { k++; continue; }
    push(name, exported);
    k = nameAt + name.length;
    continue;
  }
  return out;
}

/** The `#[test] fn name` cases a file declares, with `#[ignore]` read as skipped. */
function readTests(code: string, lineStarts: number[]): PluginTest[] {
  const out: PluginTest[] = [];
  for (const m of code.matchAll(TEST_OPEN)) {
    const after = m.index! + m[0].length;
    let j = after;
    while (j < code.length && isSpace(code[j])) j++;
    // Skip further attributes before the `fn`, watching for `#[ignore]`.
    let skipped = false;
    while (code[j] === "#" && code[j + 1] === "[") {
      const close = code.indexOf("]", j);
      if (close === -1) break;
      if (/#\[\s*ignore\b/.test(code.slice(j, close + 1))) skipped = true;
      j = close + 1;
      while (j < code.length && isSpace(code[j])) j++;
    }
    // Honour `#[ignore]` written before the test attribute.
    let b = m.index!;
    while (b > 0 && isSpace(code[b - 1])) b--;
    if (b >= 2 && code[b - 1] === "]") {
      let depth = 0, q = b - 1;
      while (q >= 0) {
        if (code[q] === "]") depth++;
        else if (code[q] === "[") { depth--; if (depth === 0) break; }
        q--;
      }
      if (q >= 0 && code[q - 1] === "#" && /#\[\s*ignore\b/.test(code.slice(q - 1, b))) skipped = true;
    }
    // Skip modifiers before the `fn` (async, unsafe, const, default, extern "C").
    for (;;) {
      let advanced = false;
      for (const mod of ["async", "unsafe", "const", "default", "extern"]) {
        if (code.startsWith(mod, j) && !isIdentCode(code[j + mod.length] ?? "")) {
          j += mod.length;
          while (j < code.length && isSpace(code[j])) j++;
          advanced = true;
          break;
        }
      }
      if (!advanced) break;
    }
    if (code.slice(j, j + 2) !== "fn" || !isSpace(code[j + 2])) continue;
    j += 2;
    while (j < code.length && isSpace(code[j])) j++;
    const name = identAt(code, j);
    if (!name) continue;
    out.push({ name, skipped, body: null, line: lineOf(lineStarts, m.index!) });
  }
  for (const m of code.matchAll(GENERATED_TEST)) {
    out.push({ name: null, skipped: false, body: null, line: lineOf(lineStarts, m.index!) });
  }
  return out;
}

/** Whether the file holds `#[cfg(…)]` items beyond `#[cfg(test)]`, which this reader does not settle. */
function hasCfgGated(code: string): boolean {
  CFG_TEST_ONLY.lastIndex = 0;
  const onlyTest = code.replace(CFG_TEST_ONLY, "");
  return /#\[\s*cfg\s*\(/.test(onlyTest);
}

/** Blank `#[cfg(test)] mod … { … }` regions: their `use` imports feed neither the boundary family
 *  nor the capability family (they are test-only). Returns a copy. */
function blankCfgTestRegions(code: string): string {
  const out = code.split("");
  const n = code.length;
  for (const m of code.matchAll(/#\[\s*cfg\s*\(\s*test\s*\)\s*\]/g)) {
    let k = m.index! + m[0].length;
    while (k < n && isSpace(code[k])) k++;
    const id = identAt(code, k);
    if (id !== "mod") continue;
    k += 3;
    while (k < n && isSpace(code[k])) k++;
    const name = identAt(code, k);
    if (name) k += name.length;
    while (k < n && isSpace(code[k])) k++;
    if (code[k] !== "{") continue;
    let depth = 0, e = k;
    for (; e < n; e++) {
      if (code[e] === "{") depth++;
      else if (code[e] === "}") { depth--; if (depth === 0) { e++; break; } }
    }
    for (let x = m.index!; x < e; x++) { if (code[x] !== "\n" && code[x] !== "\r") out[x] = " "; }
  }
  return out.join("");
}

/** Blank `macro_rules! name { … };` definitions: their bodies hold tokens, not code this reader reads. */
function blankMacroBodies(code: string): string {
  const out = code.split("");
  const n = code.length;
  for (const m of code.matchAll(/(?<![A-Za-z0-9_])macro_rules!\s*[A-Za-z_][A-Za-z0-9_]*/g)) {
    let j = m.index! + m[0].length;
    while (j < n && isSpace(code[j])) j++;
    if (code[j] !== "{") continue;
    let depth = 0, e = j;
    for (; e < n; e++) {
      if (code[e] === "{") depth++;
      else if (code[e] === "}") { depth--; if (depth === 0) { e++; break; } }
    }
    let end = e;
    while (end < n && isSpace(code[end])) end++;
    if (end < n && code[end] === ";") end++;
    for (let x = m.index!; x < end; x++) { if (code[x] !== "\n" && code[x] !== "\r") out[x] = " "; }
  }
  return out.join("");
}

/** Blank `use …;` declarations, so a fully-qualified scan does not double-count them. */
function blankUseDeclarations(code: string): string {
  const out = code.split("");
  const n = code.length;
  for (const m of code.matchAll(USE_OPEN)) {
    const semi = code.indexOf(";", m.index!);
    const end = semi === -1 ? n : semi + 1;
    for (let x = m.index!; x < end; x++) { if (code[x] !== "\n" && code[x] !== "\r") out[x] = " "; }
  }
  return out.join("");
}

/** Find the crate root directory: the deepest ancestor of `dir` holding `lib.rs` or `main.rs`. */
function findCrateRoot(ctx: PluginContext, dir: string): string | null {
  let d = dir;
  for (;;) {
    const lib = d === "" ? "lib.rs" : `${d}/lib.rs`;
    const main = d === "" ? "main.rs" : `${d}/main.rs`;
    if (ctx.exists(lib) || ctx.exists(main)) return d;
    if (d === "") return null;
    const i = d.lastIndexOf("/");
    d = i === -1 ? "" : d.slice(0, i);
  }
}

/** The module segments of a file under the crate root (`src/a/b.rs` → `["a","b"]`). */
function moduleSegsOf(fromRel: string, root: string | null): string[] | null {
  if (root === null) return null;
  const prefix = root === "" ? "" : `${root}/`;
  if (!fromRel.startsWith(prefix)) return null;
  const rel = fromRel.slice(prefix.length);
  if (rel === "lib.rs" || rel === "main.rs" || rel === "") return [];
  let segs = rel.split("/");
  const last = segs[segs.length - 1];
  if (last === "mod.rs") segs = segs.slice(0, -1);
  else if (last.endsWith(".rs")) segs[segs.length - 1] = last.slice(0, -3);
  return segs;
}

/** Resolve module segments to a delivered file: `[]` → `lib.rs`/`main.rs`, else `<seg>/…` or a `mod.rs`. */
function resolveSegs(ctx: PluginContext, root: string, segs: string[]): string | null {
  if (segs.length === 0) {
    for (const cand of [root === "" ? "lib.rs" : `${root}/lib.rs`, root === "" ? "main.rs" : `${root}/main.rs`]) {
      if (ctx.exists(cand)) return cand;
    }
    return null;
  }
  const base = root === "" ? segs.join("/") : `${root}/${segs.join("/")}`;
  for (const cand of [`${base}.rs`, `${base}/mod.rs`]) if (ctx.exists(cand)) return cand;
  return null;
}

/** Resolve a `use` path's module (a `crate::`/`self::`/`super::`-relative module) to a file, or null. */
function resolveRust(ctx: PluginContext, fromRel: string, module: string): string | null {
  const dir = fromRel.includes("/") ? fromRel.slice(0, fromRel.lastIndexOf("/")) : "";
  const parts = module.split("::");
  const root = findCrateRoot(ctx, dir);
  if (parts[0] === "crate") {
    if (root === null) return null;
    return resolveSegs(ctx, root, parts.slice(1));
  }
  if (parts[0] === "self" || parts[0] === "super") {
    const segs = moduleSegsOf(fromRel, root);
    if (segs === null || root === null) return null;
    let base = segs;
    let i = 0;
    if (parts[0] === "super") {
      while (i < parts.length && parts[i] === "super") {
        if (base.length === 0) return null;
        base = base.slice(0, -1);
        i++;
      }
    } else {
      i = 1;
    }
    return resolveSegs(ctx, root, base.concat(parts.slice(i)));
  }
  return null;
}

/** Resolve an import to its module and, for an item import, the name it takes. */
function toImport(ctx: PluginContext, fromRel: string, u: RustUse): PluginImport {
  const parts = u.path.split("::");
  const first = parts[0];
  const { module, name } = splitPath(u.path);
  const base = { target: null, candidates: [], line: u.line, how: "static" as const, capability: null };
  if (first === "std" || first === "core" || first === "alloc") {
    const builtin = parts.slice(0, 2).join("::");
    return { ...base, spec: builtin, kind: "builtin", module: builtin,
      names: parts.length > 2 && name !== "*" ? [{ name }] : [],
      externalLabel: first === "std" ? "the Rust standard library module" : "the Rust core library module" };
  }
  if (first === "crate" || first === "self" || first === "super") {
    const moduleTarget = name === "*" ? null : resolveRust(ctx, fromRel, u.path);
    const spec = moduleTarget ? u.path : module || u.path;
    const target = moduleTarget ?? resolveRust(ctx, fromRel, spec);
    return { ...base, spec, kind: "relative", module: spec, target, candidates: target ? [target] : [],
      names: moduleTarget || name === "*" ? [] : [{ name }] };
  }
  return { ...base, spec: module || u.path, kind: "package", module: first, names: name === "*" ? [] : [{ name }] };
}

/** Fully-qualified std paths in code (`std::net::…`, `std::process::…`, `std::env::…`) as builtin
 *  imports, so the shared family classifies them: a capability reached without a `use`. */
function fqImports(code: string, lineStarts: number[]): PluginImport[] {
  const out: PluginImport[] = [];
  for (const m of code.matchAll(FQ_STD)) {
    const module = `std::${m[1]}`;
    out.push({ spec: module, target: null, candidates: [], names: [], line: lineOf(lineStarts, m.index!),
      how: "static", kind: "builtin", module, capability: null, externalLabel: "the Rust standard library module" });
  }
  return out;
}

function isRustTest(rel: string): boolean {
  return /(?:^|\/)tests\//.test(rel);
}

/** `mod name;` declarations whose file is not delivered (a module this reader cannot resolve). */
function unresolvedMods(ctx: PluginContext, fromRel: string, code: string): string[] {
  const out: string[] = [];
  const parent = fromRel.slice(0, -3);
  for (const m of code.matchAll(/(?<![A-Za-z0-9_])mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g)) {
    const name = m[1];
    const dir = /(?:^|\/)(?:lib|main|mod)$/.test(parent) ? parent.slice(0, parent.lastIndexOf("/") + 1) : `${parent}/`;
    const base = dir + name;
    if (!ctx.exists(`${base}.rs`) && !ctx.exists(`${base}/mod.rs`)) out.push(name);
  }
  return out;
}

export function readRust(rel: string, text: string, ctx: PluginContext): PluginFile {
  const m = maskRust(text);
  const code = blankMacroBodies(blankCfgTestRegions(m.code));
  const uses = readUses(code, m.lineStarts);
  const byModule = new Map<string, PluginImport>();
  for (const use of uses) {
    const imp = toImport(ctx, rel, use);
    const key = JSON.stringify([imp.line, imp.kind, imp.spec, imp.target]);
    const existing = byModule.get(key);
    if (existing) existing.names.push(...imp.names);
    else byModule.set(key, imp);
  }
  const imports = [...byModule.values()];
  const symbols = readSymbols(code);
  const exportsOpen = uses.some((u) => u.exported && u.path.endsWith("::*"));
  for (const u of uses) {
    if (!u.exported || u.path.endsWith("::*") || u.alias === "_") continue;
    const name = u.alias ?? splitPath(u.path).name;
    if (!symbols.some((s) => s.name === name)) symbols.push({ name, exported: true });
  }
  const test = isRustTest(rel);
  if (!test) imports.push(...fqImports(blankUseDeclarations(code), m.lineStarts));
  const tests = readTests(m.code, m.lineStarts);
  const codeNames = new Set<string>();
  for (const k of code.matchAll(IDENT)) codeNames.add(k[0]);

  const gaps: PluginGap[] = [];
  if (exportsOpen) gaps.push({ id: "rust-glob-reexport", what: "Rust glob re-exports" });
  if (hasCfgGated(m.code)) gaps.push({ id: "cfg-gated", what: "cfg feature-gated items" });
  if (tests.some((t) => t.name === null)) gaps.push({ id: "rust-generated-tests", what: "Rust test cases generated by rstest" });
  if (/(?<![A-Za-z0-9_])macro_rules!/.test(m.code)) gaps.push({ id: "macro-rules", what: "macro_rules! definitions (their bodies are not read)" });
  if (/(?<![A-Za-z0-9_])extern(?:\s+[A-Za-z_][A-Za-z0-9_]*)?\s*\{/.test(m.code)) gaps.push({ id: "ffi", what: "extern (FFI) declarations" });
  const unresolvedImports = imports.filter((i) => i.kind === "relative" && i.target === null).map((i) => i.spec);
  if (unresolvedImports.length > 0) gaps.push({ id: "unresolved-crate-import", what: "Rust crate-relative imports that could not be resolved" });
  if (/\bmod\s+[A-Za-z_][A-Za-z0-9_]*\s*\{/.test(code)) {
    gaps.push({ id: "rust-inline-module", what: "Rust inline module scopes and exports" });
  }
  const unresolved = unresolvedMods(ctx, rel, code);
  if (unresolved.length > 0) gaps.push({ id: "unresolved-mod", what: "Rust mod declarations not resolved" });

  return {
    rel, text,
    symbols, reExports: [], exportsOpen, imports,
    capabilities: [],
    test, tests,
    codeNames,
    gaps,
  };
}

export const rustPlugin: LanguagePlugin = {
  id: "rust",
  language: "Rust",
  sourceExtensions: [".rs"],
  configExtensions: [],
  isTest: isRustTest,
  symbolChecks: ["presence"],
  read: readRust,
};
