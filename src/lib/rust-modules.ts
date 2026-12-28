/**
 * Where a Rust file sits in its crate (ADR-0133, ADR-0134): the modules it declares and the files they name,
 * who declares it, whether it is compiled for tests only, and where a `crate::`, `self::` or `super::` path
 * leads. Read from the `mod` declarations, `#[path]` included, and from the directory layout only where no
 * delivered file declares the module.
 *
 * Everything is read from the text of the files, never through another file's own facts: two files that import
 * each other would otherwise be read differently according to which comes first.
 */

import type { PluginContext, PluginSymbol } from "./language-plugin.js";
import { appliesInTestsOnly, attributesOf, blankSpans, groupEnd, isIdentCode, isIdentStart, isSpace, isTestOnlyText, lineOf, literalFrom, maskRust, testOnlySpans, type MaskedRust, type RustAttribute } from "./rust-text.js";

export const RELATIVE_HEADS = new Set(["crate", "self", "super"]);
/** The crates the toolchain ships. */
export const STD_CRATES = new Set(["std", "core", "alloc"]);

/** One name a `use` declaration brings in. */
export interface RustUse {
  /** The path, raw identifiers and a leading `::` stripped; a trailing `*` for a glob. */
  parts: string[];
  /** The name it takes in the module that holds the declaration; `*` for a glob. */
  local: string;
  line: number;
  exported: boolean;
  /** Offset of the declaration, and the inline modules that hold it. */
  at: number;
  inline: string[];
  /** Written `use ::a::b`: the head is a crate, whatever the file declares. */
  global: boolean;
}

/** A `mod x;` or `mod x { … }`. */
export interface ModDeclaration {
  name: string;
  at: number;
  line: number;
  inline: string[];
  /** The directories the inline modules around it stand for (`#[path]` renames one). */
  directories: string[];
  outOfLine: boolean;
  /** The files `#[path = "…"]` names, as written; null for a path this reading cannot decode. */
  placed: Array<string | null>;
  /** Every `#[path]` stands under a `cfg_attr`, so the ordinary place is possible too. */
  ordinary: boolean;
  /** Declared for the tests only. */
  test: boolean;
}

/** An `include!( … )`: its literal argument, or null for one computed at build time. */
export interface RustInclude { at: number; inline: string[]; path: string | null; test: boolean }

/** What one file says, before any path is followed. */
export interface RustFacts {
  rel: string;
  m: MaskedRust;
  /** The code, macro definitions blanked. */
  code: string;
  /** The code, what is compiled for tests only blanked too. */
  scan: string;
  testOnly: boolean;
  uses: RustUse[];
  scanUses: RustUse[];
  mods: ModDeclaration[];
  includes: RustInclude[];
  symbols: PluginSymbol[];
  /** The names declared at the top level, whatever their visibility. */
  names: Set<string>;
  /** `macro_rules!` definitions of the delivered code, and whether `#[macro_export]` carries them. */
  macros: Map<string, boolean>;
  /** `extern crate a as b;`: the crate behind the local name. */
  renamed: Map<string, string>;
  /** Items this reader does not see can be there: a glob import, an included file, a macro's items, an item
   *  a derive or an attribute macro makes. */
  open: boolean;
  /** A macro at the top level, or an `extern` block, declares items this reader does not list. */
  generated: boolean;
  inlineAt: (at: number) => string[];
}

/** A module: a file, and the inline modules inside it. */
export interface RustModule { file: string; inline: string[] }

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((s, i) => s === b[i]);
const dirOf = (rel: string): string => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const baseOf = (rel: string): string => rel.slice(rel.lastIndexOf("/") + 1);
const joined = (...parts: string[]): string => parts.filter((p) => p !== "").join("/");

/** A path as a project-relative one, `..` followed, or null when it leaves the project. */
export function normalized(path: string): string | null {
  if (/^(?:[/\\]|[A-Za-z]:)/.test(path)) return null;
  const out: string[] = [];
  for (const s of path.split(/[/\\]/)) {
    if (s === "" || s === ".") continue;
    if (s !== "..") out.push(s);
    else if (out.pop() === undefined) return null;
  }
  return out.join("/");
}

/** The offset past `{ … }`, `( … )` or `[ … ]` bodies of `macro_rules!` definitions: tokens, not code. */
function macroDefinitionSpans(code: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const open = /(?<![A-Za-z0-9_])macro_rules\s*!\s*(?:r#)?[A-Za-z_][A-Za-z0-9_]*\s*(?=[({[])/g;
  for (let m = open.exec(code); m; m = open.exec(code)) {
    const end = groupEnd(code, open.lastIndex);
    spans.push([m.index, end + (/^\s*;/.exec(code.slice(end, end + 64))?.[0].length ?? 0)]);
    open.lastIndex = end;
  }
  return spans;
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
    const item = tree.slice(start, i).trim().replace(/(?<![A-Za-z0-9_])r#/g, "");
    start = i + 1;
    if (ch === "{") {
      prefixes.push(prefix);
      prefix += item.replace(/\s/g, "");
      continue;
    }
    if (item) {
      const [name, alias] = item.split(/\s+as\s+/);
      const leaf = name.replace(/\s/g, "");
      leaves.push({ path: leaf === "self" && prefix ? prefix.slice(0, -2) : prefix + leaf, alias: alias?.trim() });
    }
    if (ch === "}") prefix = prefixes.pop() ?? "";
  }
  return leaves;
}

/** All imports contribute boundary facts. Only a module-level public use declares an export. */
function readUses(code: string, lineStarts: number[], inlineAt: (at: number) => string[]): RustUse[] {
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
    const exported = visibility.test(code.slice(Math.max(0, start - 512), start));
    for (const leaf of useLeaves(code.slice(start + 3, end))) {
      const parts = leaf.path.replace(/^::/, "").split("::");
      out.push({ parts, local: leaf.alias ?? parts[parts.length - 1], line: lineOf(lineStarts, start), exported, at: start,
        inline: inlineAt(start), global: leaf.path.startsWith("::") });
    }
    tokens.lastIndex = end + 1;
  }
  return out;
}

const identAt = (code: string, at: number): string | null => {
  let j = at;
  while (j < code.length && isIdentCode(code[j])) j++;
  return at === j ? null : code.slice(at, j);
};

/** The `pub` items a file exports, and every module-level item with whether it is exported.
 *  Items inside `impl`, `mod`, `fn`, `struct` and `enum` bodies (any brace depth) are not exports. */
function readSymbols(code: string): PluginSymbol[] {
  const out: PluginSymbol[] = [];
  const push = (name: string, exported: boolean): void => {
    // A type and a function can share a name: it is exported when either is.
    const known = out.find((s) => s.name === name);
    if (known) known.exported ||= exported; else out.push({ name, exported });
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
      if (code[i] === "(") i = skipWs(groupEnd(code, i));
    }
    // Modifiers before the item keyword: `const fn`, `async fn`, `unsafe fn`, `extern "C" fn`, `default fn`.
    const modifiers = /^(?:(?:async|unsafe|extern|default|safe|auto|const(?=\s+(?:(?:async|unsafe|extern|default)\s+)*fn\b))\s+)*/;
    i += modifiers.exec(code.slice(i, i + 256))![0].length;
    // A word that opens no item is left whole: `poll_fn` holds no `fn`.
    const word = /^[A-Za-z0-9_]+/.exec(code.slice(k, k + 256))![0].length;
    const kw = /^(?:fn|struct|enum|trait|const|static|type|mod|union)(?![A-Za-z0-9_])/.exec(code.slice(i, i + 16))?.[0];
    if (!kw) { k += word; continue; }
    let nameAt = skipWs(i + kw.length);
    if (kw === "static" && /^mut\s/.test(code.slice(nameAt, nameAt + 4))) nameAt = skipWs(nameAt + 3);
    if (code.startsWith("r#", nameAt)) nameAt += 2;
    const name = isIdentStart(code[nameAt] ?? "") ? identAt(code, nameAt) : null;
    if (name === null) { k += word; continue; }
    push(name, exported);
    k = nameAt + name.length;
  }
  return out;
}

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

/** Attributes that make no item: the language's own, and the helpers of derives that write only `impl`s. */
const PLAIN_ATTRIBUTES = new Set(["allow", "automatically_derived", "backtrace", "bench", "cfg", "cold", "default", "deny", "deprecated", "doc", "error",
  "expect", "export_name", "feature", "forbid", "from", "global_allocator", "ignore", "inline", "link", "link_name", "link_section", "macro_export",
  "macro_use", "must_use", "naked", "no_mangle", "no_std", "non_exhaustive", "panic_handler", "path", "proc_macro", "proc_macro_attribute", "proc_macro_derive",
  "recursion_limit", "repr", "serde", "should_panic", "source", "target_feature", "test", "track_caller", "type_length_limit", "used", "warn"]);
/** The derives of the language, and the two whose macros are known to write `impl`s only. */
const PLAIN_DERIVES = new Set(["Clone", "Copy", "Debug", "Default", "Eq", "Hash", "Ord", "PartialEq", "PartialOrd", "Serialize", "Deserialize", "Error"]);

const lastSegment = (path: string): string => path.slice(path.lastIndexOf(":") + 1).trim();

/** Can an attribute make an item of a name nobody wrote (`#[derive(Builder)]` a `ConfigBuilder`)? */
function makesItems(a: Pick<RustAttribute, "name" | "args">): boolean {
  const inside = /^\s*\(([\s\S]*)\)\s*$/.exec(a.args)?.[1] ?? "";
  if (a.name === "derive") return inside.split(",").some((d) => d.trim() !== "" && !PLAIN_DERIVES.has(lastSegment(d)));
  if (a.name === "cfg_attr") {
    // `cfg_attr(feature = "x", derive(A), b)`: each attribute after the predicate.
    return attributesOf(inside.replace(/^(?:[^(),]|\((?:[^()]|\([^()]*\))*\))*,?/, "").split(/,(?![^()]*\))/).map((s) => `#[${s}]`).join("")).some(makesItems);
  }
  return a.name !== "" && !/^(?:rustfmt|clippy|diagnostic|miri|rustdoc)::/.test(a.name) && !PLAIN_ATTRIBUTES.has(a.name) && !/(?:^|::)(?:test|rstest)$/.test(a.name);
}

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

/** The files the `#[path]` of a declaration names, `cfg_attr(…, path = "…")` included. */
function placedAt(src: string, m: MaskedRust, before: RustAttribute[]): Pick<ModDeclaration, "placed" | "ordinary"> {
  const placed: Array<string | null> = [];
  let ordinary = true;
  for (const a of before) {
    if ((a.name !== "path" && a.name !== "cfg_attr") || appliesInTestsOnly(a)) continue;
    for (const k of a.args.matchAll(a.name === "path" ? /^\s*=/g : /(?<![A-Za-z0-9_])path\s*=/g)) {
      placed.push(literalFrom(src, m, a.argsAt + k.index! + k[0].length));
      if (a.name === "path") ordinary = false;
    }
  }
  return { placed, ordinary };
}

function readMods(src: string, m: MaskedRust, attributes: RustAttribute[], inlineAt: (at: number) => string[], isTest: (at: number) => boolean): ModDeclaration[] {
  const out: ModDeclaration[] = [];
  const endingAt = new Map(attributes.map((a) => [a.end, a]));
  const around: Array<{ inline: string[]; directories: string[] }> = [];
  for (const k of m.code.matchAll(/(?<![A-Za-z0-9_#$])mod\s+(?:r#)?([A-Za-z_][A-Za-z0-9_]*)\s*([;{])/g)) {
    const before: RustAttribute[] = [];
    let at = k.index!;
    at -= /(?:\bpub(?:\s*\([^()]*\))?\s*)?$/.exec(m.code.slice(Math.max(0, at - 256), at))![0].length;
    for (;;) {
      while (at > 0 && isSpace(m.code[at - 1])) at--;
      const a = endingAt.get(at);
      if (!a || a.inner) break;
      before.push(a);
      at = a.at;
    }
    const inline = inlineAt(k.index!);
    const directories = around.find((x) => same(x.inline, inline))?.directories ?? inline;
    const { placed, ordinary } = placedAt(src, m, before);
    out.push({ name: k[1], at: k.index!, line: lineOf(m.lineStarts, k.index!), inline, directories, outOfLine: k[2] === ";", placed, ordinary, test: isTest(k.index!) });
    if (k[2] === "{") around.unshift({ inline: [...inline, k[1]], directories: [...directories, placed[0] ?? k[1]] });
  }
  return out;
}

/** `include!( … )`, also written `std::include!`. */
export const INCLUDE = /(?<![A-Za-z0-9_:$])(?:(?:::\s*)?(?:std|core)\s*::\s*(?:prelude\s*::\s*[a-z0-9_]+\s*::\s*)?)?include\s*!\s*[({[]/g;

function readFacts(rel: string, src: string): RustFacts {
  const m = maskRust(src);
  const code = blankSpans(m.code, macroDefinitionSpans(m.code));
  const spans = testOnlySpans(m.code);
  const isTest = (at: number): boolean => spans.some(([from, to]) => from <= at && at < to);
  const scan = blankSpans(code, spans);
  const inlineAt = inlineModules(m.code);
  const attributes = attributesOf(m.code);
  const uses = readUses(code, m.lineStarts, inlineAt);
  const symbols = readSymbols(code);
  const macros = new Map<string, boolean>();
  for (const k of m.code.matchAll(/(?<![A-Za-z0-9_])macro_rules\s*!\s*(?:r#)?([A-Za-z_][A-Za-z0-9_]*)/g)) {
    if (!isTest(k.index!)) macros.set(k[1], (macros.get(k[1]) ?? false) || /#\[\s*macro_export\b[^\]]*\]\s*(?:#\[[^\]]*\]\s*)*$/.test(m.code.slice(Math.max(0, k.index! - 512), k.index!)));
  }
  const names = new Set([...symbols.map((s) => s.name), ...macros.keys()]);
  for (const u of uses) if (u.local !== "*" && u.inline.length === 0) names.add(u.local);
  const renamed = new Map<string, string>();
  for (const k of code.matchAll(/(?<![A-Za-z0-9_#])extern\s+crate\s+(?:r#)?([A-Za-z_][A-Za-z0-9_]*)\s+as\s+([A-Za-z_][A-Za-z0-9_]*)/g)) renamed.set(k[2], k[1]);
  const includes = [...code.matchAll(INCLUDE)].map((k) => ({ at: k.index!, inline: inlineAt(k.index!), path: literalFrom(src, m, k.index! + k[0].length), test: isTest(k.index!) }));
  const generated = generatesItems(code);
  return {
    rel, m, code, scan, testOnly: isTestOnlyText(m.code), uses, scanUses: readUses(scan, m.lineStarts, inlineAt), mods: readMods(src, m, attributes, inlineAt, isTest),
    includes, symbols, names, macros, renamed, generated,
    open: generated || uses.some((u) => u.local === "*") || attributes.some((a) => !a.inner && !isTest(a.at) && makesItems(a)),
    inlineAt,
  };
}

/** What the nearest `Cargo.toml` above a directory says of its package. */
export interface CargoPackage {
  dir: string;
  /** The names the package and its library go by. */
  names: string[];
  /** Whether a `use` path is relative to the crate root (2015) or opens with a crate (2018 and later); null
   *  when the manifest does not say (an edition a workspace gives). */
  edition2015: boolean | null;
  /** The files its targets name (`[lib] path = …`), and those of its `[[test]]` targets. */
  roots: Set<string>;
  tests: Set<string>;
}

/** The delivered Rust files as one tree of modules. */
export class RustTree {
  private readonly known = new Map<string, RustFacts | null>();
  private readonly packages = new Map<string, CargoPackage | null>();
  private readonly tests = new Map<string, boolean | null>();
  private above: Map<string, Array<RustModule & { test: boolean; included: boolean }>> | null = null;
  private byPath: Set<string> | null = null;
  private definers: Map<string, string[]> | null = null;

  constructor(private readonly ctx: PluginContext) {}

  facts(rel: string, text?: string): RustFacts | null {
    const known = this.known.get(rel);
    if (known !== undefined) return known;
    const src = text ?? this.ctx.source?.(rel) ?? null;
    const out = src === null ? null : readFacts(rel, src);
    this.known.set(rel, out);
    return out;
  }

  private files(): readonly string[] { return this.ctx.files?.() ?? []; }

  cargo(dir: string): CargoPackage | null {
    const known = this.packages.get(dir);
    if (known !== undefined) return known;
    const text = this.ctx.config?.(joined(dir, "Cargo.toml")) ?? null;
    const out = text !== null ? readCargo(dir, text) : dir === "" ? null : this.cargo(dirOf(dir));
    this.packages.set(dir, out);
    return out;
  }

  /** Is a file the root of a target Cargo builds: named by the manifest, or by its place in the package? */
  private isTarget(rel: string): boolean {
    const cargo = this.cargo(dirOf(rel));
    if (!cargo) return /(?:^|\/)src\/bin\/[^/]+$/.test(rel) || (/(?:^|\/)tests\/[^/]+$/.test(rel) && this.isTestTarget(rel));
    return cargo.roots.has(rel) || cargo.tests.has(rel)
      || /^(?:(?:src\/bin|tests|benches|examples)\/[^/]+|build\.rs)$/.test(cargo.dir === "" ? rel : rel.slice(cargo.dir.length + 1));
  }

  /** Is a file a crate root by its name or by its manifest? */
  isRoot(rel: string): boolean {
    if (this.cargo(dirOf(rel))?.roots.has(rel)) return true;
    return this.declarers(rel).length === 0 && (/^(?:lib|main)\.rs$/.test(baseOf(rel)) || this.isTarget(rel));
  }

  /** The delivered files `mod name;` can name from a file: beside it for `lib.rs`, `main.rs`, `mod.rs`, a
   *  crate root and a file `#[path]` places, else in the directory that bears its name. */
  private children(rel: string, directories: string[], name: string): string[] {
    const beside = dirOf(rel);
    const under = rel.slice(0, -3);
    const dirs = baseOf(rel) === "mod.rs" ? [beside]
      : /^(?:lib|main)\.rs$/.test(baseOf(rel)) || this.isTarget(rel) || this.placedByPath().has(rel) ? [beside, under] : [under];
    for (const d of dirs) {
      const found = [joined(d, ...directories, `${name}.rs`), joined(d, ...directories, name, "mod.rs")].filter((f) => this.ctx.exists(f));
      if (found.length > 0) return found;
    }
    return [];
  }

  /** The project-relative files `#[path]` names for a declaration; null for one outside the project or not read. */
  placed(rel: string, d: ModDeclaration): Array<string | null> {
    const dir = d.inline.length === 0 ? dirOf(rel)
      : joined(/^(?:lib|main|mod)\.rs$/.test(baseOf(rel)) ? dirOf(rel) : rel.slice(0, -3), ...d.directories);
    return d.placed.map((p) => (p === null || /^[/\\]/.test(p) ? null : normalized(`${dir}/${p}`.replace(/^\//, ""))));
  }

  /** The delivered files a `mod x;` names. */
  targets(rel: string, d: ModDeclaration): string[] {
    const out = this.placed(rel, d).filter((p): p is string => p !== null && this.ctx.exists(p));
    return [...new Set(d.ordinary ? [...out, ...this.children(rel, d.directories, d.name)] : out)];
  }

  /** The file an `include!` with a literal argument names; undefined when the argument is computed. */
  included(rel: string, i: RustInclude): string | null | undefined {
    return i.path === null ? undefined : /^[/\\]/.test(i.path) ? null : normalized(joined(dirOf(rel), i.path));
  }

  private placedByPath(): Set<string> {
    if (this.byPath) return this.byPath;
    this.byPath = new Set();
    for (const f of this.files()) for (const d of this.facts(f)?.mods ?? []) if (d.outOfLine) for (const p of this.placed(f, d)) if (p !== null) this.byPath.add(p);
    return this.byPath;
  }

  /** The modules that declare a file, or include it. */
  private declarers(rel: string): Array<RustModule & { test: boolean; included: boolean }> {
    if (!this.above) {
      const above = this.above = new Map<string, Array<RustModule & { test: boolean; included: boolean }>>();
      const put = (target: string, by: RustModule & { test: boolean; included: boolean }): void => {
        if (target !== by.file) above.set(target, [...above.get(target) ?? [], by]);
      };
      for (const f of this.files()) {
        const facts = this.facts(f);
        for (const d of facts?.mods ?? []) if (d.outOfLine) for (const t of this.targets(f, d)) put(t, { file: f, inline: d.inline, test: d.test, included: false });
        for (const i of facts?.includes ?? []) {
          const t = this.included(f, i);
          if (t) put(t, { file: f, inline: i.inline, test: i.test, included: true });
        }
      }
    }
    return this.above.get(rel) ?? [];
  }

  /** Is a file compiled for tests only? What declares it says so (`#[cfg(test)] mod tests;`), whatever its
   *  name. A file nothing declares is a test under the `tests/` directory of its package, and nowhere else. */
  isTest(rel: string): boolean {
    const known = this.tests.get(rel);
    if (known !== undefined) return known ?? false; // null: a loop of declarations, which no crate compiles
    this.tests.set(rel, null);
    const by = this.declarers(rel);
    const out = (this.facts(rel)?.testOnly ?? false)
      || (by.length > 0 && !(this.cargo(dirOf(rel))?.roots.has(rel) ?? false) ? by.every((d) => d.test || this.isTest(d.file)) : this.isTestTarget(rel));
    this.tests.set(rel, out);
    return out;
  }

  private isTestTarget(rel: string): boolean {
    const cargo = this.cargo(dirOf(rel));
    if (cargo) return cargo.tests.has(rel) || rel.startsWith(joined(cargo.dir, "tests/"));
    // No manifest delivered: the package is the directory whose `src/` holds the crate root.
    for (let i = rel.indexOf("tests/"); i !== -1; i = rel.indexOf("tests/", i + 1)) {
      if ((i === 0 || rel[i - 1] === "/") && ["lib.rs", "main.rs"].some((f) => this.ctx.exists(joined(rel.slice(0, Math.max(0, i - 1)), "src", f)))) return true;
    }
    return false;
  }

  /** The module above a module. Empty when nothing delivered says which one it is. */
  parents(at: RustModule): RustModule[] {
    if (at.inline.length > 0) return [{ file: at.file, inline: at.inline.slice(0, -1) }];
    // A test that borrows a delivered file (`#[path = "../src/x.rs"] mod x;`) is not where its `crate::` leads.
    const all = this.declarers(at.file);
    const by = this.isTest(at.file) ? all : all.filter((d) => !d.test && !this.isTest(d.file));
    if (by.length > 0) return unique(by.flatMap((d) => (d.included ? this.parents(d) : [{ file: d.file, inline: d.inline }])));
    if (this.files().length > 0 || this.isRoot(at.file)) return [];
    // A reading of one file alone, with no tree to ask: the directory says it.
    const root = crateRootAbove(this.ctx, dirOf(at.file));
    const own = root === null ? null : segmentsUnder(at.file, root);
    return root === null || own === null || own.length === 0 ? [] : filesOfSegments(this.ctx, root, own.slice(0, -1)).map((file) => ({ file, inline: [] }));
  }

  /** Every module above a module, itself included. */
  private lineage(at: RustModule): RustModule[] {
    const out = [at];
    for (let i = 0; i < out.length && out.length < 1000; i++) {
      for (const p of this.parents(out[i])) if (!out.some((o) => o.file === p.file && same(o.inline, p.inline))) out.push(p);
    }
    return out;
  }

  /** The root modules of the crates that compile a file. */
  roots(file: string): RustModule[] {
    const tops = this.lineage({ file, inline: [] }).filter((m) => m.inline.length === 0 && this.parents(m).length === 0);
    return unique(tops.flatMap((top) => {
      if (this.isRoot(top.file)) return [top];
      const root = crateRootAbove(this.ctx, dirOf(top.file));
      const files = root === null ? [] : filesOfSegments(this.ctx, root, []);
      return files.length > 0 ? files.map((f) => ({ file: f, inline: [] })) : [top];
    }));
  }

  /** The delivered files of the same crate that define a macro under this name. */
  macroFiles(name: string, from: string, exportedOnly: boolean): string[] {
    if (!this.definers) {
      this.definers = new Map();
      for (const f of this.files()) if (!this.isTest(f)) for (const n of this.facts(f)?.macros.keys() ?? []) this.definers.set(n, [...this.definers.get(n) ?? [], f]);
    }
    const files = (this.definers.get(name) ?? []).filter((f) => !exportedOnly || this.facts(f)?.macros.get(name));
    if (files.length === 0) return [];
    const roots = new Set(this.roots(from).map((r) => r.file));
    return files.filter((f) => this.roots(f).some((r) => roots.has(r.file)));
  }

  /** Does the crate root of a file have this name (a module, or an item)? In the root itself the file's
   *  own scope has answered, unless the path is global. There, and for a toolchain crate, only a declaration
   *  counts, not what a `use` brings in. */
  atRoot(from: string, name: string, global: boolean): boolean {
    return this.roots(from).some((r) => {
      const own = r.file === from;
      const facts = own && !global ? null : this.facts(r.file);
      if (facts === null) return false;
      return (own || STD_CRATES.has(name) ? facts.symbols.some((s) => s.name === name) : facts.names.has(name)) || this.children(r.file, [], name).length > 0;
    });
  }

  /** Where the segments of a path lead from a module: each module it can end in, how many segments were
   *  modules, and whether the next one is a module whose file is not delivered. */
  descend(from: RustModule, segs: string[], k = 0): RustEnd[] {
    if (k === segs.length) return [{ at: from, taken: k, missing: false }];
    const facts = this.facts(from.file);
    const here = [{ at: from, taken: k, missing: false }];
    if (facts === null) return this.children(from.file, from.inline, segs[k]).length === 0 ? here : this.into(from, segs, k);
    const all = facts.mods.filter((d) => d.name === segs[k] && same(d.inline, from.inline));
    const mods = all.some((d) => !d.test) ? all.filter((d) => !d.test) : all;
    if (mods.length === 0) return from.inline.length > 0 || facts.names.has(segs[k]) ? here : this.into(from, segs, k);
    return mods.flatMap((d) => {
      if (!d.outOfLine) return this.descend({ file: from.file, inline: [...from.inline, d.name] }, segs, k + 1);
      const files = this.targets(from.file, d);
      return files.length === 0 ? [{ at: from, taken: k, missing: true }] : files.flatMap((file) => this.descend({ file, inline: [] }, segs, k + 1));
    });
  }

  /** A module nobody declares in the delivered text, but whose file is where it would be. */
  private into(from: RustModule, segs: string[], k: number): RustEnd[] {
    const files = this.children(from.file, from.inline, segs[k]);
    return files.length === 0 ? [{ at: from, taken: k, missing: false }] : files.flatMap((file) => this.descend({ file, inline: [] }, segs, k + 1));
  }

  /** Is an item of a module visible from another whatever its visibility: is that module above it? */
  sees(from: RustModule, module: RustModule): boolean {
    return this.lineage(from).some((m) => m.file === module.file && same(m.inline, module.inline));
  }

  /** Where a `crate::`, `self::` or `super::` path starts, and how many segments that took. */
  start(from: RustModule, parts: string[]): { modules: RustModule[]; taken: number } {
    let modules = parts[0] === "crate" ? this.roots(from.file) : [from];
    let i = parts[0] === "super" ? 0 : 1;
    for (; parts[i] === "super"; i++) modules = unique(modules.flatMap((m) => this.parents(m)));
    return { modules, taken: i };
  }
}

export interface RustEnd { at: RustModule; taken: number; missing: boolean }

function unique(modules: RustModule[]): RustModule[] {
  return modules.filter((m, i) => modules.findIndex((o) => o.file === m.file && same(o.inline, m.inline)) === i);
}

const trees = new WeakMap<PluginContext, RustTree>();

export function rustTree(ctx: PluginContext): RustTree {
  const known = trees.get(ctx) ?? new RustTree(ctx);
  trees.set(ctx, known);
  return known;
}

function readCargo(dir: string, text: string): CargoPackage {
  const out: CargoPackage = { dir, names: [], edition2015: null, roots: new Set(), tests: new Set() };
  let section = "", hasPackage = false, edition = "2015";
  for (const line of text.split("\n")) {
    section = /^\s*\[+([^\]]+)\]/.exec(line)?.[1].trim() ?? section;
    if (section === "package") {
      hasPackage = true;
      const e = /^\s*edition\s*(?:=\s*["'](\d+)["'])?/.exec(line);
      if (e) edition = e[1] ?? "";
    }
    const [, key, value] = /^\s*(name|path)\s*=\s*["']([^"']+)["']/.exec(line) ?? [];
    if (key === "name" && (section === "package" || section === "lib")) out.names.push(value.replace(/-/g, "_"));
    const target = key === "path" && /^(?:lib|bin|test|bench|example)$/.test(section) ? normalized(joined(dir, value)) : null;
    if (target !== null) (section === "test" ? out.tests : out.roots).add(target);
  }
  if (hasPackage && edition !== "") out.edition2015 = edition === "2015";
  return out;
}

/** The deepest ancestor of a directory that holds `lib.rs` or `main.rs`. */
function crateRootAbove(ctx: PluginContext, dir: string): string | null {
  for (let d = dir; ; d = dirOf(d)) {
    if (ctx.exists(joined(d, "lib.rs")) || ctx.exists(joined(d, "main.rs"))) return d;
    if (d === "") return null;
  }
}

/** The module segments of a file under the crate root (`src/a/b.rs` → `["a","b"]`). */
function segmentsUnder(rel: string, root: string): string[] {
  const segs = rel.slice(root === "" ? 0 : root.length + 1).split("/");
  const last = segs.pop()!;
  if (last !== "mod.rs" && !(segs.length === 0 && /^(?:lib|main)\.rs$/.test(last))) segs.push(last.slice(0, -3));
  return segs;
}

/** The delivered files module segments can name: `[]` → `lib.rs`/`main.rs`, else `<seg>/….rs` or a `mod.rs`. */
function filesOfSegments(ctx: PluginContext, root: string, segs: string[]): string[] {
  const names = segs.length === 0 ? ["lib.rs", "main.rs"] : [`${segs.join("/")}.rs`, `${segs.join("/")}/mod.rs`];
  return names.map((n) => joined(root, n)).filter((f) => ctx.exists(f));
}
