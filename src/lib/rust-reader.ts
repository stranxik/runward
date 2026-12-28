/**
 * ADR-0133: the Rust language plugin, the first non-JavaScript inhabitant of the language-neutral
 * analyzer seam.
 *
 * A hand-written, deterministic, offline reading of Rust source text at rest. No tree-sitter, no
 * dependency, nothing runs (ADR-0054 / `ANALYSIS_NON_SCOPE`). It reads what the families need of a
 * Rust file: the exported symbols (`pub` items), the imports (`use` and `extern crate` declarations, the
 * paths and the macros written without one, the files `#[path]` and `include!` bring in), the test cases
 * (`#[test]` functions), and the identifiers present as code. The capability classification itself is NOT
 * here: the reader supplies the full path of what is reached, and the shared families in `analyze.ts` judge
 * it against the policy table.
 *
 * It is deliberately narrower than the language, as ADR-0133 accepts, and every construction it does not
 * settle is disclosed as a `PluginGap` (never silently treated as read): `#[cfg(…)]` feature-gated items
 * beyond the test-only ones, `macro_rules!` definitions, `extern` (FFI) blocks, included files, crate-relative
 * paths and `mod` declarations it could not resolve, and inline production modules whose exports it does not
 * follow.
 *
 * `rust-modules.ts` places the files: a `crate::`, `super::` or `self::` path is walked, declaration by
 * declaration, to the deepest delivered file, and what is left of it names an item of that file. One walk
 * serves a `use` and a path written in full. `pub use …::*` globs, and items a macro generates, set
 * `exportsOpen`; named `pub use` re-exports feed the exported names.
 */

import type { LanguagePlugin, PluginContext, PluginFile, PluginGap, PluginImport, PluginTest } from "./language-plugin.js";
import { INCLUDE, RELATIVE_HEADS, STD_CRATES, rustTree, type RustEnd, type RustFacts, type RustModule, type RustTree, type RustUse } from "./rust-modules.js";
import { attributesOf, blankSpans, cfgPredicate, groupEnd, isIdentCode, isSpace, lineOf, literalText, testOnlySpans, type RustAttribute } from "./rust-text.js";

/** The identifiers, in code order, are read once per file. */
const IDENT = /[A-Za-z_][A-Za-z0-9_]*/g;

/** A word boundary that never splits an identifier: `use` opens a use declaration (`impl T + use<'a>` does not). */
const USE_OPEN = /(?<![A-Za-z0-9_#])use(?![A-Za-z0-9_]|\s*<)/g;

/** `#[test]`, `#[tokio::test]`, `#[async_std::test]`, `#[rstest]`, each with optional arguments. */
const GENERATED_TEST = /#\[\s*(?:[\w]+::)*rstest\b/g;
const TEST_OPEN = /#\[\s*(?:[A-Za-z_][A-Za-z0-9_]*::)*test(?:\s*\([^)]*\))?\s*\]/g;

const identAt = (code: string, at: number): string | null => {
  let j = at;
  while (j < code.length && isIdentCode(code[j])) j++;
  return at === j ? null : code.slice(at, j);
};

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

/** Standard macros whose arguments are plain expressions, so a path inside one is code. */
const EXPRESSION_MACROS = new Set(["assert", "assert_eq", "assert_ne", "dbg", "debug_assert", "debug_assert_eq",
  "debug_assert_ne", "eprint", "eprintln", "format", "format_args", "matches", "panic", "print", "println", "todo",
  "unimplemented", "unreachable", "vec", "write", "writeln"]);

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

/** The module a path reaches, as the same item's `use` would name it: `reqwest::blocking::get` and
 *  `reqwest::blocking::Client::new` both read `reqwest::blocking`. */
function moduleOfPath(segs: string[]): string {
  const upper = segs.findIndex((s, i) => i > 0 && /^[A-Z]/.test(s));
  return segs.slice(0, upper === -1 ? segs.length - 1 : upper).join("::");
}

/** The standard macros a bare call can name: those that reach outside the process, or read the build's
 *  environment and files, and those that only build or check a value (the policy judges the first by their
 *  `std::` path, and the second need no word). */
const REACHING_MACROS = /^(?:print|println|eprint|eprintln|dbg|env|option_env|include_str|include_bytes|thread_local|log_syntax|trace_macros|is_[a-z0-9_]+_feature_detected)$/;
const VALUE_MACROS = new Set(["assert", "assert_eq", "assert_ne", "assert_matches", "cfg", "column", "compile_error", "concat", "concat_bytes",
  "concat_idents", "debug_assert", "debug_assert_eq", "debug_assert_ne", "debug_assert_matches", "file", "format", "format_args", "line", "matches",
  "module_path", "panic", "stringify", "todo", "try", "unimplemented", "unreachable", "vec", "write", "writeln"]);

/** The import a `std`, `core` or `alloc` path stands for. `module` is the `std` name of the module, so
 *  `core::fmt` and `std::fmt` are one module to the policy and to an allowance; `spec` keeps the spelling.
 *  The macros a prelude carries are those of the crate root: `std::prelude::v1::env!` is `std::env!`. */
function stdImport(written: string[]): Pick<PluginImport, "spec" | "module" | "kind" | "target" | "candidates" | "paths" | "externalLabel"> {
  const last = written[written.length - 1].replace(/!$/, "");
  const segs = written[1] === "prelude" && written.length === 4 && (REACHING_MACROS.test(last) || VALUE_MACROS.has(last) || last === "include")
    ? [written[0], `${last}!`] : written;
  return { spec: `${segs[0]}::${segs[1]}`, module: `std::${segs[1]}`, kind: "builtin", target: null, candidates: [], paths: [["std", ...segs.slice(1)].join("::")],
    externalLabel: `the Rust ${segs[0] === "std" ? "standard" : "core"} library ${segs[1].endsWith("!") ? "macro" : "module"}` };
}

/** What a path stands for once the names of its module are followed. */
type Meaning =
  | { kind: "std"; segs: string[] }
  | { kind: "relative"; from: RustModule; parts: string[] }
  | { kind: "package"; segs: string[] }
  /** The path can name an external crate or something this reader does not see. */
  | { kind: "open" };

const allRelative = (parts: readonly string[]): boolean => parts.every((s) => RELATIVE_HEADS.has(s));

/** A glob that can bring a module name into scope: not one over an enum, nor over a std prelude. */
const opensScope = (u: RustUse): boolean => u.local === "*" && !/^[A-Z]/.test(u.parts[u.parts.length - 2] ?? "")
  && !(STD_CRATES.has(u.parts[0]) && u.parts[u.parts.length - 2] === "prelude") && !(STD_CRATES.has(u.parts[0]) && u.parts[1] === "prelude");

/** What one file's own declarations say about the head of a path. */
class RustScope {
  /** A glob import or an included file can bring in names this reader does not see. */
  readonly open: boolean;
  private readonly types = new Set<string>();

  constructor(readonly tree: RustTree, readonly facts: RustFacts) {
    const { scan } = facts;
    for (const m of scan.matchAll(/(?<![A-Za-z0-9_#])(?:struct|enum|union|trait|type)\s+(?:r#)?([A-Za-z_][A-Za-z0-9_]*)/g)) this.types.add(m[1]);
    for (const m of scan.matchAll(/(?<![A-Za-z0-9_#])(?:impl|(?:fn|struct|enum|trait|type)\s+[A-Za-z0-9_#]+)\s*<([^>]*)/g)) {
      for (const g of m[1].matchAll(/(?:^|,)\s*([a-z_][A-Za-z0-9_]*)\s*(?=$|,|=|:(?!:))/g)) this.types.add(g[1]);
    }
    this.open = facts.scanUses.some(opensScope) || /(?<![A-Za-z0-9_])include(?:_proto)?\s*!/.test(scan);
  }

  /** The inline modules whose names a module sees: its own, and those above it as far as `use super::*` goes. */
  private seen(inline: readonly string[]): string[] {
    const out = [inline.join("::")];
    for (let n = inline.length; n > 0 && this.facts.scanUses.some((u) => u.local === "*" && u.parts[0] === "super" && u.inline.join("::") === out[out.length - 1]); n--) {
      out.push(inline.slice(0, n - 1).join("::"));
    }
    return out;
  }

  /** The `use` declarations that bring a name into a module, the nearest first to have one. */
  uses(name: string, inline: readonly string[]): RustUse[] {
    const all = this.facts.scanUses.filter((u) => u.local === name);
    if (all.length === 0) return all;
    for (const module of this.seen(inline)) {
      const here = all.filter((u) => u.inline.join("::") === module);
      if (here.length > 0) return here;
    }
    return [];
  }

  /** The module that declares a name: for a type, a generic or a macro, wherever the file does. */
  private declaredIn(name: string, inline: string[]): string[] | null {
    const mods = this.facts.mods.filter((d) => d.name === name);
    const seen = mods.length === 0 ? [] : this.seen(inline);
    for (const module of seen) for (const d of mods) if (d.inline.join("::") === module) return d.inline;
    return this.types.has(name) || this.facts.macros.has(name) ? inline : null;
  }

  declares(name: string, inline: string[]): boolean { return this.declaredIn(name, inline) !== null; }

  /** `domain::x` after `mod domain;` is `self::domain::x`, after `use crate::domain;` it is `crate::domain::x`.
   *  One meaning per declaration: a name brought in twice (one `use` per `cfg`) has several. */
  meanings(inline: string[], parts: string[], global: boolean, declaration: boolean, skip: ReadonlySet<RustUse> = new Set()): Meaning[] {
    const head = parts[0];
    const { tree, facts } = this;
    const from = { file: facts.rel, inline };
    if (!global) {
      if (RELATIVE_HEADS.has(head)) return [{ kind: "relative", from, parts }];
      const renamed = facts.renamed.get(head);
      if (renamed) return renamed === "self" ? [{ kind: "relative", from, parts: ["crate", ...parts.slice(1)] }] : [external([renamed, ...parts.slice(1)])];
      const uses = this.uses(head, inline).filter((u) => !skip.has(u) && !(u.parts.length === 1 && u.parts[0] === head));
      if (uses.length > 0) return uses.flatMap((u) => this.meanings(u.inline, [...u.parts, ...parts.slice(1)], u.global, true, new Set([...skip, u])));
      const declared = this.declaredIn(head, inline);
      if (declared) return [{ kind: "relative", from: { file: facts.rel, inline: declared }, parts: ["self", ...parts] }];
    }
    // Before the 2018 edition a `use` and a `::a` start at the crate's own root: a module of that name there is meant.
    if (declaration || global) {
      const edition2015 = tree.cargo(facts.rel.includes("/") ? facts.rel.slice(0, facts.rel.lastIndexOf("/")) : "")?.edition2015 ?? null;
      if (edition2015 !== false && tree.atRoot(facts.rel, head, global)) return edition2015 ? [{ kind: "relative", from, parts: ["crate", ...parts] }] : [{ kind: "open" }];
    }
    return [external(parts)];
  }
}

const external = (segs: string[]): Meaning => (STD_CRATES.has(segs[0]) ? { kind: "std", segs } : { kind: "package", segs });

const scopes = new WeakMap<RustFacts, RustScope>();
function scopeOf(tree: RustTree, facts: RustFacts): RustScope {
  const known = scopes.get(facts) ?? new RustScope(tree, facts);
  scopes.set(facts, known);
  return known;
}

type RelativeImport = Pick<PluginImport, "spec" | "module" | "target" | "candidates" | "names" | "unsettled">;

/** What a crate-relative path reaches: files of the crate, and the standard library when a module on the way
 *  only renames a part of it (`super::time::Instant`, where the parent says `use std::time;`). */
interface Reached { imports: RelativeImport[]; std: string[][] }

/** The imports a crate-relative path stands for, for a `use` and for a path written in full alike. What the
 *  walk cannot settle carries `unsettled`, and is disclosed. Its boundary is judged all the same when the walk
 *  ends on a delivered file: `target` is null only when no file is known. */
function relativeImports(tree: RustTree, from: RustModule, parts: string[], glob: boolean, macro: boolean, hops = 0): Reached {
  const { modules, taken } = tree.start(from, parts);
  const segs = parts.slice(taken);
  const ends = modules.flatMap((m) => tree.descend(m, segs));
  const std: string[][] = [];
  const found: RelativeImport[] = [];
  for (const end of ends) {
    const past = hops < 8 ? throughUse(tree, end, segs, glob, macro, hops) : { imports: [], std: [] };
    std.push(...past.std);
    found.push(...(past.imports.length > 0 ? past.imports : endImports(tree, from, parts, taken, end, glob, macro)));
  }
  if (found.length === 0) return { imports: [unresolved(parts, glob)], std };
  // `lib.rs` and `main.rs` side by side are two crates, and a module can have a file per `cfg`: each file the
  // path can lead to is judged, and one that settles speaks for one that does not.
  const settled = found.filter((f) => f.target !== null);
  const imports = (settled.length > 0 ? settled : found.slice(0, 1)).filter((f, i, all) => all.findIndex((o) => o.target === f.target) === i);
  return { imports: imports.length > 1 ? imports.map((f) => (f.names.length > 0 ? { ...f, names: [], unsettled: true } : f)) : imports, std };
}

/** The end of a walk whose next segment is a name a `use` of that module brings in. */
function throughUse(tree: RustTree, end: RustEnd, segs: string[], glob: boolean, macro: boolean, hops: number): Reached {
  const out: Reached = { imports: [], std: [] };
  const facts = tree.facts(end.at.file);
  const name = segs[end.taken];
  if (facts === null || name === undefined || end.missing) return out;
  for (const u of facts.scanUses) {
    // An item a `use` names is judged at that `use`: only a module, or a crate renamed, is followed further.
    if (u.local !== name || u.inline.join("::") !== end.at.inline.join("::") || /^[A-Z]/.test(u.parts[u.parts.length - 1])) continue;
    for (const m of scopeOf(tree, facts).meanings(u.inline, [...u.parts, ...segs.slice(end.taken + 1)], u.global, true, new Set([u]))) {
      if (m.kind === "std" && m.segs.length > 1) out.std.push(glob ? [...m.segs, "*"] : m.segs);
      if (m.kind !== "relative" || allRelative(m.parts)) continue;
      const next = relativeImports(tree, m.from, m.parts, glob, macro, hops + 1);
      out.std.push(...next.std);
      // `use crate as c;` names no module: what is behind it is judged here, as nothing else would.
      if (allRelative(u.parts)) out.imports.push(...next.imports);
    }
  }
  return out;
}

function endImports(tree: RustTree, from: RustModule, parts: string[], taken: number, end: RustEnd, glob: boolean, macro: boolean): RelativeImport[] {
  const { at: { file, inline } } = end;
  const rest = [...inline, ...parts.slice(taken + end.taken)];
  const spec = parts.slice(0, Math.max(taken, parts.length - rest.length)).join("::");
  const at = { spec, module: spec, target: file, candidates: [file], names: [] };
  const nowhere = unresolved(parts, glob);
  const own = file === from.file;
  if (rest.length === 0 || (own && inline.length > 0)) return [at];
  // A module declared there whose file is not delivered.
  if (end.missing) return [nowhere];
  const facts = tree.facts(file);
  if (facts === null) return [{ ...at, names: [{ name: rest[0] }] }];
  // A private item is visible in its own module and in the modules under it.
  if (facts.names.has(rest[0])) return [own || tree.sees(from, { file, inline: [] }) ? at : { ...at, names: [{ name: rest[0] }] }];
  if (tree.isRoot(file)) {
    // An exported macro is named from the crate root wherever it is defined.
    const definers = rest.length === 1 ? tree.macroFiles(rest[0], from.file, true) : [];
    if (definers.length === 1) return [{ ...at, target: definers[0], candidates: definers }];
    if (definers.length > 1 || macro || !facts.open) return [nowhere];
  }
  if (own) return [facts.open ? at : nowhere];
  return [{ ...at, names: facts.open ? [] : [{ name: rest[0] }], unsettled: true }];
}

/** A path that leads to no file this reading knows. */
function unresolved(parts: string[], glob: boolean): RelativeImport {
  const spec = (glob ? parts : parts.slice(0, -1)).join("::") || parts.join("::");
  return { spec, module: spec, target: null, candidates: [], names: glob ? [] : [{ name: parts[parts.length - 1] }], unsettled: true };
}

/** What the reading of one file's code needs of the file and of the tree. */
interface CodeReading {
  tree: RustTree;
  facts: RustFacts;
  scope: RustScope;
  /** The code, test-only items and `use` declarations blanked. */
  text: string;
  /** The package's own names. */
  own: readonly string[];
  /** The spans whose tokens are not settled as code. */
  opaque: (at: number) => boolean;
  /** Attributes whose text is documentation: `#[doc = include_str!("../README.md")]` compiles no code. */
  documentation: (at: number) => boolean;
  /** The argument of an `include!`: `env!("OUT_DIR")` there only says where the file is. */
  included: (at: number) => boolean;
}

/** What the paths written without a `use` stand for, and what keeps some of them open. */
interface CodeImports {
  imports: PluginImport[];
  openPath: boolean;
  openLocal: boolean;
  /** Local names of standard library modules a path of this file goes through. */
  followed: Set<string>;
}

const within = (spans: ReadonlyArray<readonly [number, number]>) => (at: number): boolean => spans.some(([a, b]) => a <= at && at < b);

/** The paths written without a `use`, as the imports they stand for, so the shared families judge both
 *  spellings alike: to std, to an external crate, and to another module of the crate. A path outside the
 *  language and outside the file's own names can only name a crate, or valid Rust would not compile. What
 *  keeps a path from being settled (a glob import, an included file, a macro's tokens, the package's own
 *  library, a module not delivered) is disclosed, never judged. */
function qualifiedImports(r: CodeReading): CodeImports {
  const { text, facts, scope, tree } = r;
  const imports = new Map<string, PluginImport>();
  const out: CodeImports = { imports: [], openPath: false, openLocal: false, followed: new Set() };
  const keep = (key: string, imp: PluginImport): void => { if (!imports.has(key)) imports.set(key, imp); };
  for (const m of text.matchAll(PATH)) {
    const read = pathSegments(text, m);
    if (!read) continue;
    const at = m.index!;
    const opaque = r.opaque(at);
    const before = text.slice(Math.max(0, at - 64), at);
    const head = read.segs[0];
    if (ATTRIBUTE_TOOLS.has(head) && (opaque || /#!?\[\s*$/.test(before))) continue;
    if (/\bpub\s*\(\s*in\s+$/.test(before)) continue; // a visibility, which reaches nothing
    const inline = facts.inlineAt(at);
    const viaUse = !read.global && !RELATIVE_HEADS.has(head) && scope.uses(head, inline).length > 0;
    const local = viaUse || scope.declares(head, inline) || facts.renamed.has(head);
    if (!read.global && !RELATIVE_HEADS.has(head) && !local && (!/^[a-z_]/.test(head) || LANGUAGE_HEADS.has(head))) continue;
    const macro = /^\s*!(?!=)/.test(text.slice(at + m[0].length, at + m[0].length + 8));
    if (macro && r.documentation(at)) continue;
    const shared = { line: lineOf(facts.m.lineStarts, at), how: "static" as const, capability: null, qualified: true, names: [] };
    const keepStd = (segs: string[]): void => {
      const imp = stdImport(macro && !segs[segs.length - 1].endsWith("!") ? [...segs.slice(0, -1), `${segs[segs.length - 1]}!`] : segs);
      // `include!` is read on its own, with the file it names.
      if (!r.included(at) && (imp.paths![0] !== "std::include!" || !STD_CRATES.has(head))) keep(`${imp.spec} ${imp.paths![0]}`, { ...shared, ...imp });
    };
    const settled = read.global || local || head === "std" || RELATIVE_HEADS.has(head) || !scope.open;
    for (const meaning of scope.meanings(inline, read.segs, read.global, false)) {
      if (meaning.kind === "std") {
        if (!settled) { out.openPath = true; continue; }
        if (viaUse) out.followed.add(head);
        if (meaning.segs.length > 1) keepStd(meaning.segs);
      } else if (meaning.kind === "relative") {
        if (allRelative(meaning.parts)) continue;
        const reached = relativeImports(tree, meaning.from, meaning.parts, false, macro);
        for (const segs of reached.std) { if (viaUse) out.followed.add(head); keepStd(segs); }
        // A name a `use` brings in is judged at that `use`, unless it only renames the crate or a parent.
        if (viaUse && !scope.uses(head, inline).some((u) => allRelative(u.parts))) continue;
        for (const imp of reached.imports) {
          if (imp.target === facts.rel) continue;
          if (opaque || imp.unsettled) out.openLocal = true;
          // The names are left out: whether the item exists is the compiler's question, asked of a `use` only.
          if (!opaque && imp.target !== null) keep(`${imp.target} ${imp.unsettled ?? false}`, { ...shared, kind: "relative", ...imp, names: [] });
        }
      } else if (viaUse) continue;
      else if (meaning.kind === "open" || opaque || !settled || r.own.includes(meaning.segs[0])) out.openPath = true;
      else keep(meaning.segs.join("::"), { ...shared, spec: moduleOfPath(meaning.segs), target: null, candidates: [], kind: "package", module: meaning.segs[0], paths: [meaning.segs.join("::")] });
    }
  }
  macroCalls(r, out, keep);
  out.imports = [...imports.values()];
  return out;
}

/** The macros called by their bare name: a standard one that reaches outside is its `std::` path, one of the
 *  crate is the file that defines it, and one whose definition is not found is disclosed. */
function macroCalls(r: CodeReading, out: CodeImports, keep: (key: string, imp: PluginImport) => void): void {
  const { text, facts, scope, tree } = r;
  for (const m of text.matchAll(/(?<![A-Za-z0-9_$:#])(?<!:\s)(?:r#)?([A-Za-z_][A-Za-z0-9_]*)\s*!\s*[({[]/g)) {
    const name = m[1];
    const at = m.index!;
    if (KEYWORDS.has(name) || name === "macro_rules" || name === "include" || facts.macros.has(name) || scope.uses(name, facts.inlineAt(at)).length > 0) continue;
    if (r.documentation(at) || r.included(at)) continue;
    const shared = { line: lineOf(facts.m.lineStarts, at), how: "static" as const, capability: null, qualified: true, names: [] };
    const files = tree.macroFiles(name, facts.rel, false);
    if (files.length === 0) {
      if (VALUE_MACROS.has(name)) continue;
      if (REACHING_MACROS.test(name)) keep(`std::${name}!`, { ...shared, ...stdImport(["std", `${name}!`]) });
      else out.openPath = true;
    } else if (files.length > 1 || r.opaque(at)) out.openLocal = true;
    else keep(`${files[0]} false`, { ...shared, kind: "relative", spec: `${name}!`, module: `${name}!`, target: files[0], candidates: files });
  }
}

/** Is a `use` of a whole standard library module judged by what the file reaches through it (`use std::time;`
 *  then `time::Duration`)? Yes when a path goes through its name and nothing else can: not when the module is
 *  handed on (`pub use`), nor when a macro definition, whose body is not read, names it. */
function judgedByPaths(r: CodeReading, u: RustUse, segs: string[], followed: ReadonlySet<string>): boolean {
  if (u.exported || u.local === "*" || u.local === "_" || !followed.has(u.local) || !/^[a-z_]/.test(segs[segs.length - 1])) return false;
  const { m, scan } = r.facts;
  const macroBodies = removed(blankSpans(m.code, testOnlySpans(m.code)), scan);
  return !new RegExp(`(?<![A-Za-z0-9_])${u.local}\\s*::`).test(macroBodies);
}

/** What a text holds that a later one of the same length has blanked. */
function removed(before: string, after: string): string {
  let out = "";
  for (let i = 0; i < before.length; i++) out += before[i] === after[i] ? " " : before[i];
  return out;
}

const OPEN_CRATE_GAP: PluginGap = { id: "rust-qualified-crate", coreOnly: true, what: "Rust paths that may name an external crate (a glob import, an included file, a macro's arguments, a macro whose definition is not found or the package's own name leave it open)" };
const OPEN_LOCAL_GAP: PluginGap = { id: "rust-qualified-local", coreOnly: true, what: "Rust paths to the crate's own modules written in full that could not be resolved (a module not delivered, a macro's arguments, an item the reading does not see)" };
const INCLUDE_GAP: PluginGap = { id: "rust-include", what: "Rust files brought in by `include!` (their code is not read as part of the file that includes them)" };
const ATTRIBUTE_GAP: PluginGap = { id: "rust-attribute-path", coreOnly: true, what: "Rust paths written as text in an attribute (`#[serde(with = \"…\")]`)" };

/** The imports `use` declarations make. */
function usedImports(r: CodeReading, followed: ReadonlySet<string>): { imports: PluginImport[]; openUse: boolean; macroUse: boolean } {
  const { facts, scope, tree } = r;
  const byModule = new Map<string, PluginImport>();
  let openUse = false, macroUse = false;
  const put = (imp: PluginImport): void => {
    const key = JSON.stringify([imp.line, imp.kind, imp.spec, imp.target, imp.unsettled]);
    const existing = byModule.get(key);
    if (existing) { existing.names.push(...imp.names); existing.paths?.push(...imp.paths ?? []); } else byModule.set(key, imp);
  };
  for (const u of facts.scanUses) {
    const base = { line: u.line, how: "static" as const, capability: null };
    const glob = u.local === "*" && u.parts[u.parts.length - 1] === "*";
    const names = glob ? [] : [{ name: u.parts[u.parts.length - 1] }];
    const putStd = (segs: string[]): void => {
      // `use std as s;` names no module, and `use std::time;` can be judged where its name is used.
      if (segs.length > 1 && !judgedByPaths(r, u, segs, followed)) put({ ...base, ...stdImport(segs), names: segs.length > 2 ? names : [] });
    };
    for (const m of scope.meanings(u.inline, u.parts, u.global, true, new Set([u]))) {
      if (m.kind === "std") putStd(m.segs);
      else if (m.kind === "open") openUse = true;
      else if (m.kind === "package") {
        // The package's own library, or a type a glob import brings in: no external crate to judge.
        if (r.own.includes(m.segs[0]) || (scope.open && !u.global && /^[A-Z]/.test(m.segs[0]))) { openUse = true; continue; }
        put({ ...base, target: null, candidates: [], spec: m.segs.slice(0, -1).join("::") || m.segs[0], kind: "package", module: m.segs[0], names, paths: [m.segs.join("::")] });
      } else {
        const path = glob ? m.parts.slice(0, -1) : m.parts;
        if (!glob && allRelative(path)) continue; // `use crate as c;`: judged where the new name is used
        const reached = relativeImports(tree, m.from, path, glob, false);
        reached.std.forEach(putStd);
        // A `use` in the arguments of a macro (`cfg_if!`) is judged where it leads, not on the names: the
        // branches of the macro can each bring the same name in from elsewhere.
        const inMacro = r.opaque(u.at);
        if (inMacro) macroUse = true;
        for (const imp of reached.imports) put({ ...base, kind: "relative", ...imp, names: inMacro ? [] : [...imp.names] });
      }
    }
  }
  return { imports: [...byModule.values()], openUse, macroUse };
}

/** What a file brings in by a declaration that is not a `use`: `extern crate x;`, `mod x;` and its `#[path]`,
 *  `include!`. */
function declaredImports(r: CodeReading): { imports: PluginImport[]; openUse: boolean } {
  const { facts, tree, text } = r;
  const imports: PluginImport[] = [];
  let openUse = false;
  const base = { how: "static" as const, capability: null, names: [] };
  for (const m of text.matchAll(/(?<![A-Za-z0-9_#])extern\s+crate\s+(?:r#)?([A-Za-z_][A-Za-z0-9_]*)/g)) {
    if (STD_CRATES.has(m[1]) || m[1] === "self") continue;
    if (r.own.includes(m[1]) || r.opaque(m.index!)) openUse = true;
    else imports.push({ ...base, line: lineOf(facts.m.lineStarts, m.index!), spec: m[1], module: m[1], target: null, candidates: [], kind: "package", paths: [m[1]] });
  }
  const file = (line: number, spec: string, rel: string | null, declares: boolean): void => {
    imports.push({ ...base, line, spec, module: spec, kind: "relative", target: rel !== null && tree.facts(rel) !== null ? rel : null, candidates: rel === null ? [] : [rel], ...(declares ? { declares } : {}) });
  };
  for (const d of facts.mods) {
    if (!d.outOfLine || d.test) continue;
    const placed = tree.placed(facts.rel, d);
    placed.forEach((p, i) => { if (d.placed[i] !== null) file(d.line, `mod ${d.name}`, p, false); });
    for (const t of tree.targets(facts.rel, d)) if (!placed.includes(t)) file(d.line, `mod ${d.name}`, t, true);
  }
  for (const i of facts.includes) {
    const rel = i.test ? undefined : tree.included(facts.rel, i);
    if (rel !== undefined) file(lineOf(facts.m.lineStarts, i.at), `include!("${i.path}")`, rel, false);
  }
  return { imports, openUse };
}

/** Is there a path in the text of an attribute (`#[serde(default = "crate::adapters::load")]`)? A derive reads
 *  it as code. What names a type of the file, or the file itself, reaches nothing. */
function attributePaths(r: CodeReading, attributes: RustAttribute[]): boolean {
  const { facts, tree, scope } = r;
  for (const a of attributes) {
    for (const lit of facts.m.literals) {
      if (lit[0] < a.argsAt || lit[1] > a.end) continue;
      const key = /([A-Za-z_][A-Za-z0-9_]*)\s*=\s*$/.exec(facts.m.code.slice(a.at, lit[0]))?.[1] ?? "";
      if (a.name === "doc" || a.name === "path" || /^(?:doc|note|reason|since|feature|path|link|name|issue)$/.test(key)) continue;
      const path = /^\s*(::)?\s*((?:r#)?[A-Za-z_]\w*(?:\s*::\s*(?:r#)?[A-Za-z_]\w*)+)/.exec(literalText(facts.m.src, lit) ?? "");
      if (!path) continue;
      const segs = path[2].replace(/\s|r#/g, "").split("::");
      const inline = facts.inlineAt(a.at);
      const local = scope.uses(segs[0], inline).length > 0;
      if (!path[1] && !local && (/^[A-Z]/.test(segs[0]) || LANGUAGE_HEADS.has(segs[0]) && !RELATIVE_HEADS.has(segs[0]))) continue;
      const own = scope.meanings(inline, segs, path[1] !== undefined, false).every((m) => m.kind === "relative"
        && relativeImports(tree, m.from, m.parts, false, false).imports.every((i) => i.target === facts.rel));
      if (!own) return true;
    }
  }
  return false;
}

/** Derives nothing in the file names (`#[macro_use] extern crate serde_derive;` at the root brings them). */
function unnamedDerive(r: CodeReading, attributes: RustAttribute[]): boolean {
  return attributes.some((a) => (a.name === "derive" ? [a.args] : a.name === "cfg_attr" ? [...a.args.matchAll(/\bderive\s*(\([^()]*\))/g)].map((m) => m[1]) : [])
    .some((args) => [...args.matchAll(/(?<![A-Za-z0-9_:])([A-Za-z_][A-Za-z0-9_]*)\s*(?=[,)])/g)]
      .some((d) => !LANGUAGE_DERIVES.has(d[1]) && r.scope.uses(d[1], r.facts.inlineAt(a.at)).length === 0)));
}
const LANGUAGE_DERIVES = new Set(["Clone", "Copy", "Debug", "Default", "Eq", "Hash", "Ord", "PartialEq", "PartialOrd", "CoercePointee", "ConstParamTy"]);

export function readRust(rel: string, text: string, ctx: PluginContext): PluginFile {
  const tree = rustTree(ctx);
  const facts = tree.facts(rel, text)!;
  const { m, scan } = facts;
  const scope = scopeOf(tree, facts);
  const test = tree.isTest(rel);
  const attributes = attributesOf(scan);
  const reading: CodeReading = {
    tree, facts, scope, text: blankUseDeclarations(scan), own: tree.cargo(rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "")?.names ?? [],
    opaque: within(unsettledSpans(scan)),
    documentation: within(attributes.filter((a) => a.name === "doc" || /\bdoc\s*=/.test(a.args)).map((a) => [a.at, a.end])),
    included: within(facts.includes.map((i) => [i.at, groupEnd(scan, i.at + /^[^({[]*/.exec(scan.slice(i.at))![0].length)])),
  };
  const code: CodeImports = test ? { imports: [], openPath: false, openLocal: false, followed: new Set() } : qualifiedImports(reading);
  // `use time::Instant;` after `use std::time;` goes through the name too.
  for (const u of facts.scanUses) {
    if (u.parts.length > 1 && !u.global) for (const by of scope.uses(u.parts[0], u.inline)) if (by !== u) code.followed.add(u.parts[0]);
  }
  const used = usedImports(reading, code.followed);
  const declared = test ? { imports: [], openUse: false } : declaredImports(reading);
  const imports = [...used.imports, ...declared.imports, ...code.imports];

  const symbols = facts.symbols.map((s) => ({ ...s }));
  const exported = facts.uses.filter((u) => u.exported && u.inline.length === 0 && isModuleLevel(facts.code, u.at));
  const globReexport = exported.some((u) => u.local === "*");
  for (const u of exported) {
    if (u.local === "*" || u.local === "_") continue;
    const known = symbols.find((s) => s.name === u.local);
    if (known) known.exported = true; else symbols.push({ name: u.local, exported: true });
  }
  const tests = readTests(m.code, m.lineStarts);
  const codeNames = new Set<string>();
  for (const k of (test ? facts.code : blankTestModules(facts)).matchAll(IDENT)) codeNames.add(k[0]);

  const gaps: PluginGap[] = [];
  const gap = (when: boolean, g: PluginGap): void => { if (when) gaps.push(g); };
  gap(code.openLocal, OPEN_LOCAL_GAP);
  gap(code.openPath || used.openUse || declared.openUse || (!test && unnamedDerive(reading, attributes)), OPEN_CRATE_GAP);
  gap(!test && attributePaths(reading, attributes), ATTRIBUTE_GAP);
  gap(globReexport, { id: "rust-glob-reexport", what: "Rust glob re-exports" });
  gap(attributesOf(m.code).some((a) => cfgPredicate(a) !== null && testOnlySpans(m.code.slice(a.at, a.end)).length === 0), { id: "cfg-gated", what: "cfg feature-gated items" });
  gap(tests.some((t) => t.name === null), { id: "rust-generated-tests", what: "Rust test cases generated by rstest" });
  gap(facts.includes.some((i) => !i.test), INCLUDE_GAP);
  gap(/(?<![A-Za-z0-9_])macro_rules\s*!/.test(m.code), { id: "macro-rules", what: "macro_rules! definitions (their bodies are not read)" });
  gap(/(?<![A-Za-z0-9_])extern(?:\s+[A-Za-z_][A-Za-z0-9_]*)?\s*\{/.test(m.code), { id: "ffi", what: "extern (FFI) declarations" });
  gap(used.macroUse || used.imports.some((i) => i.kind === "relative" && i.unsettled), { id: "unresolved-crate-import", what: "Rust crate-relative imports that could not be resolved" });
  gap(facts.mods.some((d) => !d.outOfLine && !d.test), { id: "rust-inline-module", what: "Rust inline module scopes and exports" });
  gap(facts.mods.some((d) => d.outOfLine && !d.test && tree.targets(rel, d).length === 0), { id: "unresolved-mod", what: "Rust mod declarations not resolved" });

  return {
    rel, text,
    symbols, reExports: [], exportsOpen: globReexport || facts.generated, imports,
    capabilities: [],
    test, tests,
    codeNames,
    gaps,
  };
}

/** The code, inline modules compiled for tests only blanked: a cited symbol only they carry is not delivered. */
function blankTestModules(facts: RustFacts): string {
  const spans = testOnlySpans(facts.m.code).filter(([from, to]) => facts.mods.some((d) => d.test && !d.outOfLine && from <= d.at && d.at < to));
  return blankSpans(facts.code, spans);
}

/** Is an offset outside every brace? */
function isModuleLevel(code: string, at: number): boolean {
  let depth = 0;
  for (let i = 0; i < at; i++) { if (code[i] === "{") depth++; else if (code[i] === "}") depth--; }
  return depth === 0;
}

export const rustPlugin: LanguagePlugin = {
  id: "rust",
  language: "Rust",
  sourceExtensions: [".rs"],
  configExtensions: [],
  isTest: (rel, ctx) => rustTree(ctx).isTest(rel),
  symbolChecks: ["presence"],
  read: readRust,
};
