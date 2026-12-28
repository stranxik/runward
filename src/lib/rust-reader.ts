/**
 * ADR-0133: the Rust language plugin, the first non-JavaScript inhabitant of the language-neutral
 * analyzer seam.
 *
 * A hand-written, deterministic, offline reading of Rust source text at rest. No tree-sitter, no
 * dependency, nothing runs (ADR-0054 / `ANALYSIS_NON_SCOPE`). It reads what the families need of a
 * Rust file: the exported symbols (`pub` items), the imports (`use` declarations, and the paths to
 * `std` or an external crate written without one), the test cases (`#[test]` functions), and the identifiers present as code. The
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
 * `super::x` to the parent module, `self::x` to the module that holds it, inline modules included). A
 * path is walked to the deepest delivered file, and what is left of it names an item of that file. One
 * walk serves a `use` and a path written in full. `pub use …::*` globs, and items a macro generates, set
 * `exportsOpen`; named `pub use` re-exports feed the exported names.
 */

import type { LanguagePlugin, PluginContext, PluginFile, PluginGap, PluginImport, PluginSymbol, PluginTest } from "./language-plugin.js";

/** The identifiers, in code order, are read once per file. */
const IDENT = /[A-Za-z_][A-Za-z0-9_]*/g;

/** A word boundary that never splits an identifier: `use` opens a use declaration (`impl T + use<'a>` does not). */
const USE_OPEN = /(?<![A-Za-z0-9_#])use(?![A-Za-z0-9_]|\s*<)/g;

/** `#[test]`, `#[tokio::test]`, `#[async_std::test]`, `#[rstest]`, each with optional arguments. */
const GENERATED_TEST = /#\[\s*(?:[\w]+::)*rstest\b/g;
const TEST_OPEN = /#\[\s*(?:[A-Za-z_][A-Za-z0-9_]*::)*test(?:\s*\([^)]*\))?\s*\]/g;

/** `#[cfg(test)]`, whose items the reader does read (they are tests). */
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
  /** Offset of the declaration, for the inline module that holds it. */
  at: number;
  /** Written `use ::a::b`: the head is a crate, whatever the file declares. */
  global: boolean;
}

/** Expand a use tree into full paths, retaining aliases for the enclosing module's export set. */
function useLeaves(tree: string): Array<{ path: string; alias?: string; global: boolean }> {
  const leaves: Array<{ path: string; alias?: string; global: boolean }> = [];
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
      const full = leaf === "self" && prefix ? prefix.slice(0, -2) : prefix + leaf;
      leaves.push({ path: full.replace(/^::/, ""), alias, global: full.startsWith("::") });
    }
    if (ch === "}") prefix = prefixes.pop() ?? "";
  }
  return leaves;
}

/** All imports contribute boundary facts. Only a module-level public use declares an export. */
function readUses(code: string, lineStarts: number[]): RustUse[] {
  const out: RustUse[] = [];
  const tokens = /[{}]|(?<![A-Za-z0-9_#])use(?![A-Za-z0-9_]|\s*<)/g;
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
      out.push({ ...leaf, line: lineOf(lineStarts, start), exported, at: start });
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
    if (!name) return;
    // A type and a function can share a name: it is exported when either is.
    const same = out.find((s) => s.name === name);
    if (same) same.exported ||= exported; else out.push({ name, exported });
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
    // A word that opens no item is left whole: `poll_fn` holds no `fn`.
    const word = /^[A-Za-z0-9_]+/.exec(code.slice(k, k + 256))![0].length;
    if (!kw) { k += word; continue; }
    let nameAt = skipWs(i + kw.length);
    if (kw === "static" && /^mut\s/.test(code.slice(nameAt, nameAt + 4))) nameAt = skipWs(nameAt + 3);
    const name = isIdentStart(code[nameAt] ?? "") ? identAt(code, nameAt) : null;
    if (name === null) { k += word; continue; }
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

/** The delivered files module segments can name: `[]` → `lib.rs`/`main.rs`, else `<seg>/….rs` or a `mod.rs`. */
function filesOfSegs(ctx: PluginContext, root: string, segs: string[]): string[] {
  const at = (name: string): string => (root === "" ? name : `${root}/${name}`);
  const path = segs.join("/");
  return (segs.length === 0 ? [at("lib.rs"), at("main.rs")] : [at(`${path}.rs`), at(`${path}/mod.rs`)]).filter((f) => ctx.exists(f));
}

/** The names a delivered file declares at its top level, whatever their visibility. */
interface RustNames {
  names: Set<string>;
  /** `mod x;`: a module whose code is in another file. */
  outOfLine: Set<string>;
  /** Items this reader does not see can be there: a glob import, an included file, a macro's items. */
  open: boolean;
  /** Names written inside an attribute (`#[make_varule(FooULE)]`): a macro can declare them. */
  inAttributes: Set<string>;
}

const RELATIVE_HEADS = new Set(["crate", "self", "super"]);

/** The code outside every brace: a file's own items, their bodies blanked. */
function topLevel(code: string): string {
  let depth = 0, out = "", from = 0;
  for (const m of code.matchAll(/[{}]/g)) {
    if (m[0] === "{") { if (depth++ === 0) { out += code.slice(from, m.index! + 1); from = m.index! + 1; } }
    else if (depth > 0 && --depth === 0) from = m.index!;
  }
  return depth === 0 ? out + code.slice(from) : out;
}

/** `lazy_static! { … }` or an `extern` block at the top of a file: items this reader does not list. */
function generatesItems(source: string): boolean {
  const code = topLevel(source);
  return /(?:^|[;}\]])\s*(?!macro_rules\b)(?:[A-Za-z_][A-Za-z0-9_]*\s*::\s*)*[A-Za-z_][A-Za-z0-9_]*\s*!\s*[({[]/.test(code)
    || /(?<![A-Za-z0-9_])extern\s*\{/.test(code);
}

const namesByContext = new WeakMap<PluginContext, Map<string, RustNames | null>>();

/** Read from the text, never through the target's own facts: two files that import each other would
 *  otherwise be read differently according to which comes first. */
function namesOfFile(ctx: PluginContext, rel: string): RustNames | null {
  const cache = namesByContext.get(ctx) ?? new Map<string, RustNames | null>();
  namesByContext.set(ctx, cache);
  const known = cache.get(rel);
  if (known !== undefined) return known;
  const text = ctx.source?.(rel) ?? null;
  let out: RustNames | null = null;
  if (text !== null) {
    const m = maskRust(text);
    const code = blankMacroBodies(m.code);
    const uses = readUses(code, m.lineStarts);
    const names = new Set(readSymbols(code).map((s) => s.name));
    for (const u of uses) if (!u.path.endsWith("*")) names.add(u.alias ?? splitPath(u.path).name);
    for (const k of m.code.matchAll(/(?<![A-Za-z0-9_])macro_rules!\s*([A-Za-z_][A-Za-z0-9_]*)/g)) names.add(k[1]);
    const outOfLine = new Set([...code.matchAll(OUT_OF_LINE_MOD)].map((k) => k[1]));
    const inAttributes = new Set([...code.matchAll(/#!?\[[^\]]*\]/g)].flatMap((k) => k[0].match(IDENT) ?? []));
    out = { names, outOfLine, inAttributes, open: uses.some((u) => u.path.endsWith("*")) || generatesItems(code) };
  }
  cache.set(rel, out);
  return out;
}

const OUT_OF_LINE_MOD = /(?<![A-Za-z0-9_])mod\s+(?:r#)?([A-Za-z_][A-Za-z0-9_]*)\s*;/g;

/** The inline modules (`mod a { mod b { … } }`) that hold an offset, outermost first. */
function inlineModules(code: string): (at: number) => string[] {
  const spans: Array<{ name: string; start: number; end: number }> = [];
  const open: Array<number | null> = [];
  for (const m of code.matchAll(/(?<![A-Za-z0-9_#])mod\s+(?:r#)?([A-Za-z_][A-Za-z0-9_]*)\s*\{|[{}]/g)) {
    if (m[0] === "}") {
      const span = open.pop();
      if (span !== undefined && span !== null) spans[span].end = m.index!;
    } else if (m[1] === undefined) open.push(null);
    else { open.push(spans.length); spans.push({ name: m[1], start: m.index!, end: code.length }); }
  }
  return (at) => spans.filter((s) => s.start < at && at < s.end).map((s) => s.name);
}

/** Is a file the module its place says it is? `#[path = "x.rs"] mod y;` puts it elsewhere, and then `super`
 *  is not the parent directory's module. Asked of the nearest delivered file above it. */
function declaredInPlace(ctx: PluginContext, root: string, own: string[]): boolean {
  for (let n = own.length - 1; n >= 0; n--) {
    const above = filesOfSegs(ctx, root, own.slice(0, n));
    if (above.length === 0) continue;
    return above.some((f) => { const known = namesOfFile(ctx, f); return known === null || known.outOfLine.has(own[own.length - 1]); });
  }
  return true;
}

/** Where a `crate::`, `self::` or `super::` path leads: the deepest delivered file, how many of the
 *  path's segments name a module on the way, and the segments left, which name an item of that file. */
function walkPath(ctx: PluginContext, fromRel: string, inline: string[], parts: string[]): { file: string; written: number; rest: string[]; within: boolean } | null {
  const root = findCrateRoot(ctx, fromRel.includes("/") ? fromRel.slice(0, fromRel.lastIndexOf("/")) : "");
  const own = moduleSegsOf(fromRel, root);
  if (root === null || own === null) return null;
  const inPlace = own.length === 0 || declaredInPlace(ctx, root, own);
  if (parts[0] !== "crate" && !inPlace) return null;
  const here = own.concat(inline);
  let base = parts[0] === "crate" ? [] : here;
  let i = parts[0] === "super" ? 0 : 1;
  for (; parts[i] === "super"; i++) {
    if (base.length === 0) return null;
    base = base.slice(0, -1);
  }
  const segs = base.concat(parts.slice(i));
  for (let n = segs.length; n >= 0; n--) {
    // A path that starts in this file's own module is this file, however the file is reached.
    const files = n === own.length && own.every((s, k) => segs[k] === s) ? [fromRel] : filesOfSegs(ctx, root, segs.slice(0, n));
    if (files.length === 0) continue;
    const rest = segs.slice(n);
    // `lib.rs` and `main.rs` side by side are two crates: the one that declares the name, else the first.
    const file = files.find((f) => rest.length > 0 && namesOfFile(ctx, f)?.names.has(rest[0])) ?? files[0];
    return { file, written: Math.max(i, parts.length - rest.length), rest, within: !inPlace || segs.slice(0, n).every((s, k) => here[k] === s) };
  }
  return null;
}

/** The import a crate-relative path stands for, for a `use` and for a path written in full alike. What
 *  the walk cannot settle carries `unsettled`: the reader discloses it, and the boundary does not judge it. */
function relativeImport(ctx: PluginContext, fromRel: string, inline: string[], parts: string[], glob: boolean): Pick<PluginImport, "spec" | "module" | "target" | "candidates" | "names" | "unsettled"> {
  const found = walkPath(ctx, fromRel, inline, parts);
  if (found === null) {
    const spec = (glob ? parts : parts.slice(0, -1)).join("::") || parts.join("::");
    return { spec, module: spec, target: null, candidates: [], names: glob ? [] : [{ name: parts[parts.length - 1] }], unsettled: true };
  }
  const { file, rest, within } = found;
  const spec = parts.slice(0, found.written).join("::");
  const at = { spec, module: spec, target: file, candidates: [file], names: [] };
  if (rest.length === 0 || file === fromRel) return at;
  const known = namesOfFile(ctx, file);
  if (known === null) return { ...at, names: [{ name: rest[0] }] };
  // A module declared there whose file is not delivered, or sits where `#[path]` says.
  if (known.outOfLine.has(rest[0])) return { ...at, target: null, candidates: [], unsettled: true };
  // A private item is visible in its own module and in the modules under it.
  if (known.names.has(rest[0])) return within ? at : { ...at, names: [{ name: rest[0] }] };
  // An exported macro is named from the crate root wherever it is defined.
  const root = /(?:^|\/)(?:lib|main)\.rs$/.test(file);
  return { ...at, names: known.open || root || known.inAttributes.has(rest[0]) ? [] : [{ name: rest[0] }], unsettled: true };
}

/** The path a name declared more than once in the file stands for (one per `cfg`, or per inline module). */
const SEVERAL = "?";

/** The path a `use` or a path in code stands for once the file's own names are followed: `domain::x`
 *  after `mod domain;` is `self::domain::x`, after `use crate::domain;` it is `crate::domain::x`. */
function followLocal(parts: string[], scope: RustScope): string[] {
  let out = parts;
  for (let hops = 0; hops < 8; hops++) {
    const head = out[0];
    if (RELATIVE_HEADS.has(head)) return out;
    const paths = scope.bound.get(head);
    if (paths === undefined) return out;
    const path = paths.find((p) => p.split("::")[0] !== head);
    if (path === undefined) return paths.length > 0 ? out : ["self", ...out];
    if (new Set(paths).size > 1) return [SEVERAL, ...out];
    out = [...path.split("::"), ...out.slice(1)];
  }
  return out;
}

/** The import a `std`, `core` or `alloc` path stands for. `module` is the `std` name of the module, so
 *  `core::fmt` and `std::fmt` are one module to the policy and to an allowance; `spec` keeps the spelling. */
function stdImport(segs: string[]): Pick<PluginImport, "spec" | "module" | "kind" | "target" | "candidates" | "paths" | "externalLabel"> {
  const bare = segs[1].replace(/!$/, "");
  return { spec: `${segs[0]}::${bare}`, module: `std::${bare}`, kind: "builtin", target: null, candidates: [], paths: [["std", ...segs.slice(1)].join("::")],
    externalLabel: segs[0] === "std" ? "the Rust standard library module" : "the Rust core library module" };
}

/** Resolve an import to its module and, for an item import, the name it takes. Null for a `use` that only
 *  renames the crate, `std` or a parent module: what it reaches is judged where the new name is used. */
function toImport(ctx: PluginContext, fromRel: string, u: RustUse, scope: RustScope, inline: string[]): PluginImport | null {
  const parts = u.global ? u.path.split("::") : followLocal(u.path.split("::"), scope);
  const first = parts[0];
  const glob = parts[parts.length - 1] === "*";
  const path = glob ? parts.slice(0, -1) : parts;
  const name = parts[parts.length - 1];
  const base = { line: u.line, how: "static" as const, capability: null };
  if (STD_CRATES.has(first)) {
    if (parts.length === 1) return null;
    return { ...base, ...stdImport(parts), names: parts.length > 2 && !glob ? [{ name }] : [] };
  }
  if (RELATIVE_HEADS.has(first)) {
    if (!glob && path.every((s) => RELATIVE_HEADS.has(s))) return null;
    return { ...base, kind: "relative", ...relativeImport(ctx, fromRel, inline, path, glob) };
  }
  if (first === SEVERAL) {
    const spec = parts.slice(1).join("::");
    return { ...base, kind: "relative", spec, module: spec, target: null, candidates: [], names: [], unsettled: true };
  }
  const { module } = splitPath(parts.join("::"));
  return { ...base, target: null, candidates: [], spec: module || first, kind: "package", module: first, names: glob ? [] : [{ name }] };
}

/** A path written in code: `a::b`, `::a::b`. A path that goes on after a generic (`Vec<T>::x::y`) or
 *  a macro variable (`$x::y`) has no head to read: the caller sets those aside. */
const PATH = /(?<![A-Za-z0-9_$#])(?:::\s*|(?<!::\s*))(?:r#)?[A-Za-z_][A-Za-z0-9_]*(?:\s*::\s*(?:r#)?[A-Za-z_][A-Za-z0-9_]*)+/g;

/** Keywords that can stand right before a global path (`impl ::serde::Serialize for X`). */
const KEYWORDS = new Set(["as", "async", "await", "box", "break", "const", "continue", "dyn", "else", "extern", "fn", "for",
  "if", "impl", "in", "let", "loop", "match", "move", "mut", "pub", "ref", "return", "static", "type", "unsafe", "use",
  "where", "while", "yield"]);

/** Lowercase path heads the language itself defines: they name no crate. */
const LANGUAGE_HEADS = new Set(["crate", "self", "super", "bool", "char", "str", "f16", "f32", "f64", "f128",
  "i8", "i16", "i32", "i64", "i128", "isize", "u8", "u16", "u32", "u64", "u128", "usize"]);

/** Tool names an attribute path can open with (`#[rustfmt::skip]`, `#[allow(clippy::all)]`): no crates. */
const ATTRIBUTE_TOOLS = new Set(["clippy", "diagnostic", "miri", "rust_analyzer", "rustc", "rustdoc", "rustfmt"]);

/** The crates the toolchain ships. */
const STD_CRATES = new Set(["std", "core", "alloc"]);

/** Standard macros whose arguments are plain expressions, so a path inside one is code. */
const EXPRESSION_MACROS = new Set(["assert", "assert_eq", "assert_ne", "dbg", "debug_assert", "debug_assert_eq",
  "debug_assert_ne", "eprint", "eprintln", "format", "format_args", "matches", "panic", "print", "println", "todo",
  "unimplemented", "unreachable", "vec", "write", "writeln"]);

/** The offset past the bracket that closes the one at `open`. */
function groupEnd(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if ((c === ")" || c === "]" || c === "}") && --depth === 0) return i + 1;
  }
  return code.length;
}

/** The end of the item, statement or field an attribute opens, from the first character after it. */
function attributedEnd(code: string, from: number): number {
  let i = from;
  for (;;) {
    while (isSpace(code[i])) i++;
    if (code[i] !== "#" || code[i + 1] !== "[") break;
    i = groupEnd(code, i + 1);
  }
  const head = /^(?:pub(?:\s*\([^)]*\))?\s+)?([a-z_]+)\b/.exec(code.slice(i, i + 200))?.[1] ?? "";
  // A declaration ends at its `;`, braces included; an item with a body ends at its `}`; a field, an
  // argument or a match arm ends at its `,`.
  const toSemicolon = /^(?:use|let|static|type)$/.test(head) || (head === "const" && !/^[^=;{]*\bfn\b/.test(code.slice(i, i + 200)));
  const item = /^(?:fn|impl|struct|enum|union|trait|mod|unsafe|async|const|extern|macro_rules)$/.test(head);
  while (i < code.length) {
    const c = code[i];
    if (c === "(" || c === "[" || c === "{") {
      i = groupEnd(code, i);
      if (c === "{" && !toSemicolon) return i;
    } else if (c === ";") return i + 1;
    else if (c === "," && !item && !toSemicolon) return i + 1;
    else if (c === ")" || c === "]" || c === "}") return i;
    else i++;
  }
  return i;
}

/** Blank everything compiled for tests only: whatever `#[cfg(test)]` or `#[cfg(all(test, …))]` opens
 *  (a module, a function, an `impl`, a field), and the test functions. */
function blankTestOnly(code: string): string {
  if (/#!\[\s*cfg\s*\(\s*test\s*\)\s*\]/.test(code)) return "";
  let out = "";
  let at = 0;
  const open = /#\[\s*(?:cfg\s*\(\s*(?:test\s*\)|all\s*\(\s*test\s*[,)])|(?:[A-Za-z_][A-Za-z0-9_]*\s*::\s*)*(?:test|rstest)\s*[(\]])/g;
  for (let m = open.exec(code); m; m = open.exec(code)) {
    const end = attributedEnd(code, groupEnd(code, code.indexOf("[", m.index)));
    out += code.slice(at, m.index) + code.slice(m.index, end).replace(/[^\r\n]/g, " ");
    at = open.lastIndex = end;
  }
  return out + code.slice(at);
}

/** What a file's own declarations say about the head of a path. */
interface RustScope {
  /** Names the file declares or brings in, with the full paths a `use` gives them. */
  bound: Map<string, string[]>;
  /** `extern crate a as b;`: the crate behind the local name. */
  renamed: Map<string, string>;
  /** `mod x;`: modules declared here whose code is in another file. */
  outOfLine: Set<string>;
  /** A glob import or an included file can bring in names this reader does not see. */
  open: boolean;
}

/** A glob that can bring a module name into scope: not one over an enum, nor over a std prelude. */
const opensScope = (path: string): boolean =>
  path.endsWith("*") && !/(?:^|::)[A-Z][A-Za-z0-9_]*::\*$/.test(path) && !/^(?:std|core|alloc)::(?:.*::)?prelude::/.test(path);

function readScope(code: string, uses: RustUse[]): RustScope {
  const bound = new Map<string, string[]>();
  const renamed = new Map<string, string>();
  const bind = (name: string, path?: string): void => {
    const key = name.replace(/^r#/, "");
    const paths = bound.get(key) ?? [];
    if (path) paths.push(path);
    bound.set(key, paths);
  };
  // A name is bound in the whole file, whatever block declares it: the reading would rather leave a
  // path to an inline module (disclosed on its own) than call a local name a crate.
  for (const m of code.matchAll(/(?<![A-Za-z0-9_#])(?:mod|struct|enum|union|trait|type)\s+((?:r#)?[A-Za-z_][A-Za-z0-9_]*)/g)) bind(m[1]);
  for (const m of code.matchAll(/(?<![A-Za-z0-9_#])(?:impl|(?:fn|struct|enum|trait|type)\s+[A-Za-z0-9_#]+)\s*<([^>]*)/g)) {
    for (const g of m[1].matchAll(/(?:^|,)\s*([a-z_][A-Za-z0-9_]*)\s*(?=$|,|=|:(?!:))/g)) bind(g[1]);
  }
  for (const m of code.matchAll(/(?<![A-Za-z0-9_#])extern\s+crate\s+([A-Za-z_][A-Za-z0-9_]*)\s+as\s+([A-Za-z_][A-Za-z0-9_]*)/g)) {
    if (m[1] === "self") bind(m[2]); else renamed.set(m[2], m[1]);
  }
  for (const u of uses) if (!u.path.endsWith("*")) bind(u.alias ?? splitPath(u.path).name, u.path);
  const outOfLine = new Set([...code.matchAll(OUT_OF_LINE_MOD)].map((m) => m[1]));
  return { bound, renamed, outOfLine, open: uses.some((u) => opensScope(u.path)) || /(?<![A-Za-z0-9_])include(?:_proto)?\s*!/.test(code) };
}

/** The spans whose tokens are not settled as code: the arguments of a macro that is not a standard
 *  expression macro, and the arguments of an attribute other than `derive`. */
function unsettledSpans(code: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const m of code.matchAll(/(?<![A-Za-z0-9_])([A-Za-z_][A-Za-z0-9_]*)\s*!\s*(?:[A-Za-z_][A-Za-z0-9_]*\s*)?[([{]/g)) {
    if (KEYWORDS.has(m[1]) || EXPRESSION_MACROS.has(m[1])) continue;
    const open = m.index! + m[0].length - 1;
    spans.push([open, groupEnd(code, open)]);
  }
  for (const m of code.matchAll(/#!?\[\s*(?!derive\b)[A-Za-z0-9_:\s]*[(=]/g)) {
    spans.push([m.index! + m[0].length - 1, groupEnd(code, code.indexOf("[", m.index!))]);
  }
  // Merged and in order, so the caller walks them once beside the paths.
  spans.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else merged.push(s);
  }
  return merged;
}

/** A path as its segments, and whether it is global (`::a::b`), or null when its head is not one. */
function pathSegments(code: string, m: RegExpMatchArray): { segs: string[]; global: boolean } | null {
  const segs = m[0].replace(/\s|r#/g, "").split("::");
  let global = segs[0] === "";
  if (global) {
    segs.shift();
    const before = code.slice(Math.max(0, m.index! - 64), m.index!);
    if (/[>\])]$/.test(before)) return null;
  } else if (KEYWORDS.has(segs[0])) {
    segs.shift();
    global = true;
  }
  return segs.length < 2 ? null : { segs, global };
}

/** What a path's head leads to: the path with the file's own names followed (`std` and its siblings, an
 *  external crate, a `crate::` path), `settled` false when the head can be a local name this reader does not
 *  see, or null when the path is a local name's, judged where that name is declared or imported. */
function readHead(segs: string[], global: boolean, scope: RustScope, rootModule: (name: string) => boolean): { segs: string[]; settled: boolean } | null {
  const head = segs[0];
  // Before the 2018 edition `::a` is the crate's own root: a module of that name leaves it open.
  if (global) return { segs, settled: !rootModule(head) };
  if (RELATIVE_HEADS.has(head)) return { segs, settled: true };
  if (!/^[a-z_]/.test(head) || LANGUAGE_HEADS.has(head)) return null;
  const crate = scope.renamed.get(head);
  if (crate) return { segs: [crate, ...segs.slice(1)], settled: true };
  const paths = scope.bound.get(head);
  if (paths) {
    // `use std as s;` and `use crate as c;` name no module, so what follows them is read here. A std module
    // is followed too (`use std::hash;` then `hash::RandomState`): the policy can tell its items apart.
    const alias = paths.find((p) => STD_CRATES.has(p.split("::")[0]) || p.split("::").every((s) => RELATIVE_HEADS.has(s)));
    if (alias) return { segs: [...alias.split("::"), ...segs.slice(1)], settled: true };
    return scope.outOfLine.has(head) ? { segs: ["self", ...segs], settled: true } : null;
  }
  return { segs, settled: head === "std" || !scope.open };
}

/** The names the nearest `Cargo.toml` above a file gives its own package and library: from `main.rs`,
 *  `my_app::run()` is the package's own code, not an external crate. */
function ownCrateNames(ctx: PluginContext, dir: string): string[] {
  let manifest: string | null = null;
  for (let d = dir; ; d = d.includes("/") ? d.slice(0, d.lastIndexOf("/")) : "") {
    manifest = ctx.config?.(d === "" ? "Cargo.toml" : `${d}/Cargo.toml`) ?? null;
    if (manifest !== null || d === "") break;
  }
  const names: string[] = [];
  let section = "";
  for (const line of (manifest ?? "").split("\n")) {
    section = /^\s*\[([^\]]+)\]/.exec(line)?.[1].trim() ?? section;
    const name = /^\s*name\s*=\s*["']([^"']+)["']/.exec(line)?.[1];
    if (name && (section === "package" || section === "lib")) names.push(name.replace(/-/g, "_"));
  }
  return names;
}

/** The module a path reaches, as the same item's `use` would name it: `reqwest::blocking::get` and
 *  `reqwest::blocking::Client::new` both read `reqwest::blocking`. */
function moduleOfPath(segs: string[]): string {
  const upper = segs.findIndex((s, i) => i > 0 && /^[A-Z]/.test(s));
  return segs.slice(0, upper === -1 ? segs.length - 1 : upper).join("::");
}

/** What the reading of one file's paths needs of the file and of the tree. */
interface PathReading {
  ctx: PluginContext;
  rel: string;
  /** The code, test-only items blanked. */
  scan: string;
  lineStarts: number[];
  scope: RustScope;
  inline: (at: number) => string[];
  rootModule: (name: string) => boolean;
  /** The package's own names. */
  own: readonly string[];
}

/** The paths written without a `use`, as the imports they stand for, so the shared families judge both
 *  spellings alike: to std, to an external crate, and to another module of the crate. A path outside the
 *  language and outside the file's own names can only name a crate, or valid Rust would not compile. What
 *  keeps a path from being settled (a glob import, an included file, a macro's tokens, the package's own
 *  library, a module not delivered) is disclosed, never judged. */
function qualifiedImports(r: PathReading): { imports: PluginImport[]; gaps: PluginGap[] } {
  const text = blankUseDeclarations(r.scan);
  const spans = unsettledSpans(text);
  const imports = new Map<string, PluginImport>();
  let openPath = false, openLocal = false;
  let next = 0;
  for (const m of text.matchAll(PATH)) {
    const read = pathSegments(text, m);
    if (!read) continue;
    while (next < spans.length && spans[next][1] <= m.index!) next++;
    const opaque = next < spans.length && spans[next][0] <= m.index!;
    const before = text.slice(Math.max(0, m.index! - 64), m.index!);
    if (ATTRIBUTE_TOOLS.has(read.segs[0]) && (opaque || /#!?\[\s*$/.test(before))) continue;
    if (/\bpub\s*\(\s*in\s+$/.test(before)) continue; // a visibility, which reaches nothing
    const found = readHead(read.segs, read.global, r.scope, r.rootModule);
    if (!found) continue;
    const { segs } = found;
    const line = lineOf(r.lineStarts, m.index!);
    const shared = { line, how: "static" as const, capability: null, qualified: true, names: [] };
    const keep = (key: string, imp: PluginImport): void => { if (!imports.has(key)) imports.set(key, imp); };
    if (RELATIVE_HEADS.has(segs[0])) {
      if (segs.every((s) => RELATIVE_HEADS.has(s))) continue;
      const imp = relativeImport(r.ctx, r.rel, r.inline(m.index!), segs, false);
      if (imp.target === r.rel) continue;
      if (opaque || imp.unsettled) openLocal = true;
      // The names are left out: whether the item exists is the compiler's question, asked of a `use` only.
      if (!opaque && imp.target !== null) keep(`${imp.target} ${imp.unsettled ?? false}`, { ...shared, kind: "relative", ...imp, names: [] });
      continue;
    }
    if (STD_CRATES.has(segs[0])) {
      if (!found.settled && segs[0] !== "std") { openPath = true; continue; }
      const macro = /^\s*!(?!=)/.test(text.slice(m.index! + m[0].length, m.index! + m[0].length + 8));
      const imp = stdImport(macro ? [...segs.slice(0, -1), `${segs[segs.length - 1]}!`] : segs);
      keep(imp.paths![0], { ...shared, ...imp });
      continue;
    }
    if (opaque || !found.settled || r.own.includes(segs[0])) { openPath = true; continue; }
    const spec = moduleOfPath(segs);
    keep(spec, { ...shared, spec, target: null, candidates: [], kind: "package", module: segs[0] });
  }
  const gaps: PluginGap[] = [];
  if (openLocal) gaps.push({ id: "rust-qualified-local", coreOnly: true, what: "Rust paths to the crate's own modules written in full that could not be resolved (a module not delivered, a macro's arguments, an item the reading does not see)" });
  if (openPath) gaps.push(OPEN_CRATE_GAP);
  return { imports: [...imports.values()], gaps };
}

const OPEN_CRATE_GAP: PluginGap = { id: "rust-qualified-crate", coreOnly: true, what: "Rust paths that may name an external crate (a glob import, an included file, a macro's arguments or the package's own name leave it open)" };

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
  const scan = blankTestOnly(code);
  const uses = readUses(scan, m.lineStarts);
  const scope = readScope(scan, uses);
  const inline = inlineModules(scan);
  const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
  const own = ownCrateNames(ctx, dir);
  const byModule = new Map<string, PluginImport>();
  let openUse = false, macroUse = false;
  const spans = unsettledSpans(scan);
  for (const use of uses) {
    const imp = toImport(ctx, rel, use, scope, inline(use.at));
    if (imp === null) continue;
    // The package's own library, or a type a glob import brings in: no external crate to judge.
    if (imp.kind === "package" && (own.includes(imp.module) || (scope.open && !use.global && /^[A-Z]/.test(imp.module)))) { openUse = true; continue; }
    // A `use` in the arguments of a macro (`cfg_if!`) is judged where it leads, not on the names: the
    // branches of the macro can each bring the same name in from elsewhere.
    if (imp.kind === "relative" && spans.some(([a, b]) => a < use.at && use.at < b)) { macroUse = true; imp.names = []; }
    const key = JSON.stringify([imp.line, imp.kind, imp.spec, imp.target, imp.unsettled]);
    const existing = byModule.get(key);
    if (existing) { existing.names.push(...imp.names); existing.paths?.push(...imp.paths ?? []); }
    else byModule.set(key, imp);
  }
  const imports = [...byModule.values()];
  const symbols = readSymbols(code);
  const globReexport = uses.some((u) => u.exported && u.path.endsWith("::*"));
  const generated = generatesItems(code);
  for (const u of uses) {
    if (!u.exported || u.path.endsWith("::*") || u.alias === "_") continue;
    const name = u.alias ?? splitPath(u.path).name;
    if (!symbols.some((s) => s.name === name)) symbols.push({ name, exported: true });
  }
  const test = isRustTest(rel);
  const root = findCrateRoot(ctx, dir);
  const qualified = test ? { imports: [], gaps: [] }
    : qualifiedImports({ ctx, rel, scan, lineStarts: m.lineStarts, scope, inline, own, rootModule: (name) => root !== null && filesOfSegs(ctx, root, [name]).length > 0 });
  imports.push(...qualified.imports);
  const tests = readTests(m.code, m.lineStarts);
  const codeNames = new Set<string>();
  for (const k of code.matchAll(IDENT)) codeNames.add(k[0]);

  const gaps: PluginGap[] = [...qualified.gaps];
  if (openUse && !gaps.includes(OPEN_CRATE_GAP)) gaps.push(OPEN_CRATE_GAP);
  if (globReexport) gaps.push({ id: "rust-glob-reexport", what: "Rust glob re-exports" });
  if (hasCfgGated(m.code)) gaps.push({ id: "cfg-gated", what: "cfg feature-gated items" });
  if (tests.some((t) => t.name === null)) gaps.push({ id: "rust-generated-tests", what: "Rust test cases generated by rstest" });
  if (/(?<![A-Za-z0-9_])macro_rules!/.test(m.code)) gaps.push({ id: "macro-rules", what: "macro_rules! definitions (their bodies are not read)" });
  if (/(?<![A-Za-z0-9_])extern(?:\s+[A-Za-z_][A-Za-z0-9_]*)?\s*\{/.test(m.code)) gaps.push({ id: "ffi", what: "extern (FFI) declarations" });
  if (macroUse || imports.some((i) => i.kind === "relative" && i.unsettled && !i.qualified)) gaps.push({ id: "unresolved-crate-import", what: "Rust crate-relative imports that could not be resolved" });
  if (/\bmod\s+[A-Za-z_][A-Za-z0-9_]*\s*\{/.test(code)) {
    gaps.push({ id: "rust-inline-module", what: "Rust inline module scopes and exports" });
  }
  const unresolved = unresolvedMods(ctx, rel, code);
  if (unresolved.length > 0) gaps.push({ id: "unresolved-mod", what: "Rust mod declarations not resolved" });

  return {
    rel, text,
    symbols, reExports: [], exportsOpen: globReexport || generated, imports,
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
