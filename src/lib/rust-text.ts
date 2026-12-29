/**
 * Rust source as text (ADR-0133): comments and strings blanked, attributes found, and what is compiled for
 * tests only set aside. No module, no import, no policy: `rust-modules.ts` places the files, `rust-reader.ts`
 * reads what they reach.
 */

/** The masked Rust text: comments, string contents and character literals blanked, every offset and
 *  line kept. A brace inside a string never closes a block, a `use` inside a comment imports nothing. */
export interface MaskedRust {
  src: string;
  code: string;
  lineStarts: number[];
  /** The string literals, as written: a path is read from one (`#[path = "x.rs"]`, `include!("x.rs")`). */
  literals: Array<[number, number]>;
}

/** An identifier can hold any letter (`évaluer`). In masked code nothing else is left outside ASCII, or the
 *  compiler refuses the file: the three readers write the two classes `[A-Za-z_\x80-\uffff]` and `[\w\x80-\uffff]`. */
export const isIdentStart = (c: string): boolean => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_" || c >= "\x80";
export const isIdentCode = (c: string): boolean => isIdentStart(c) || (c >= "0" && c <= "9");
/** Is a name written as a type, a variant or a constant? */
export const isCapital = (name: string | undefined): boolean => /^\p{Lu}/u.test(name ?? "");
export const isSpace = (c: string | undefined): boolean => c === " " || c === "\t" || c === "\n" || c === "\r";

/** A file this reading gives up on, rather than hold the whole check: nested or tangled past any code a
 *  person or a generator writes. It is disclosed as not read. */
export class PastBound extends Error {}
/** How deep inline modules and a `use` tree may go, and the predicate of a `cfg` or a `cfg_attr`. */
export const MAX_DEPTH = 256;
export const MAX_PREDICATE = 32;
/** How many declarations of one name, and how many steps from one to the next, are followed. */
export const MAX_MEANINGS = 64;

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

export function maskRust(written: string): MaskedRust {
  // Identifiers are compared as the compiler does, composed; and what it takes for a blank is a plain space here.
  const src = written.normalize("NFC").replace(/[\v\f\x85\u200e\u200f\u2028\u2029\ufeff]/g, " ");
  const out = src.split("");
  const literals: Array<[number, number]> = [];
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
        if (src[i] === "r") literals.push([i, end]);
      } else if (src[i] === '"') {
        end = quotedStringEnd(src, i);
        literals.push([i, end]);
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
  return { src, code: out.join(""), lineStarts, literals };
}

export function lineOf(lineStarts: number[], index: number): number {
  let lo = 0, hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= index) lo = mid; else hi = mid - 1;
  }
  return lo + 1;
}

/** The brackets of a text, matched in one pass. */
export interface Brackets {
  /** The offset past the bracket that closes the one at `open`, or the end of the text. */
  end: (open: number) => number;
  /** The innermost bracket open at an offset, or -1. */
  around: (at: number) => number;
}

export function bracketsOf(code: string): Brackets {
  const ends = new Map<number, number>();
  const above = new Map<number, number>();
  const opens: number[] = [];
  const stack: number[] = [];
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === "(" || c === "[" || c === "{") { above.set(i, stack[stack.length - 1] ?? -1); stack.push(i); opens.push(i); }
    else if (c === ")" || c === "]" || c === "}") { const open = stack.pop(); if (open !== undefined) ends.set(open, i + 1); }
  }
  const end = (open: number): number => ends.get(open) ?? code.length;
  return {
    end,
    around: (at) => {
      let open = opens[lastBelow(opens.length, (k) => opens[k] < at)] ?? -1;
      while (open !== -1 && end(open) <= at) open = above.get(open)!;
      return open;
    },
  };
}

/** The last index of an ordered list for which a test holds, or -1. */
function lastBelow(length: number, holds: (index: number) => boolean): number {
  let lo = -1, hi = length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (holds(mid)) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** Spans in order, those that touch made one. */
export function merged(spans: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to); else out.push([from, to]);
  }
  return out;
}

/** Is an offset in one of the spans? */
export function within(spans: ReadonlyArray<readonly [number, number]>): (at: number) => boolean {
  const list = merged(spans);
  return (at) => at < (list[lastBelow(list.length, (k) => list[k][0] <= at)]?.[1] ?? -1);
}

/** The parts of a list separated by its own commas, those inside a bracket left whole. */
export function splitArguments(list: string): string[] {
  const out: string[] = [];
  const brackets = bracketsOf(list);
  let from = 0;
  for (let i = 0; i <= list.length; i++) {
    const c = list[i];
    if (c === "(" || c === "[" || c === "{") i = brackets.end(i) - 1;
    else if (c === "," || i === list.length) { out.push(list.slice(from, i)); from = i + 1; }
  }
  return out.map((s) => s.trim()).filter((s) => s !== "");
}

/** Does a `cfg` predicate hold only when the tests are built? `all(unix, test)` does; `any(test, feature = "x")`
 *  does not: the feature alone puts the code in a delivered build. One nested past the bound is taken not to:
 *  the code is judged. */
export function requiresTest(predicate: string, depth = 0): boolean {
  if (predicate.trim() === "test") return true;
  if (depth > MAX_PREDICATE) return false;
  const m = /^(all|any)\s*\(([\s\S]*)\)$/.exec(predicate.trim());
  if (!m) return false;
  const parts = splitArguments(m[2]);
  return m[1] === "all" ? parts.some((p) => requiresTest(p, depth + 1)) : parts.length > 0 && parts.every((p) => requiresTest(p, depth + 1));
}

/** One attribute, `#[name(args)]` or `#![name = …]`. */
export interface RustAttribute {
  at: number;
  /** The offset past its closing bracket. */
  end: number;
  inner: boolean;
  /** The attribute's path, spaces removed (`tokio::test`). */
  name: string;
  /** What follows the name inside the bracket, masked: `(test)`, `= ` and a blanked string. */
  args: string;
  argsAt: number;
}

export function attributesOf(code: string, brackets = bracketsOf(code)): RustAttribute[] {
  const out: RustAttribute[] = [];
  const open = /(?<![\w\x80-\uffff])#\s*(!?)\s*\[/g;
  for (let m = open.exec(code); m; m = open.exec(code)) {
    const from = open.lastIndex;
    const end = brackets.end(from - 1);
    const name = /^\s*(?:unsafe\s*\(\s*)?((?:::\s*)?[A-Za-z_\x80-\uffff][\w\x80-\uffff]*(?:\s*::\s*[A-Za-z_\x80-\uffff][\w\x80-\uffff]*)*)/.exec(code.slice(from, end));
    const argsAt = from + (name?.[0].length ?? 0);
    out.push({ at: m.index, end, inner: m[1] === "!", name: (name?.[1] ?? "").replace(/\s/g, ""), args: code.slice(argsAt, end - 1), argsAt });
    open.lastIndex = end;
  }
  return out;
}

/** Does a `cfg_attr` apply only when the tests are built? */
export function appliesInTestsOnly(a: RustAttribute): boolean {
  return a.name === "cfg_attr" && requiresTest(splitArguments(/^\s*\(([\s\S]*)\)\s*$/.exec(a.args)?.[1] ?? "")[0] ?? "");
}

/** The predicate of a `cfg` attribute, or null for any other attribute. */
export function cfgPredicate(a: RustAttribute): string | null {
  return a.name === "cfg" ? /^\s*\(([\s\S]*)\)\s*$/.exec(a.args)?.[1] ?? "" : null;
}

/** The offset past the generic arguments a `<` opens, or -1 when it reads as a comparison. One pass answers
 *  for every `<` it goes through: `known` keeps the answers. */
function genericsEnd(code: string, open: number, brackets: Brackets, known: Map<number, number>): number {
  const stack: number[] = [];
  let lastIf = -1;
  for (let i = open; i < code.length && !known.has(open); i++) {
    const c = code[i];
    if (c === "<") stack.push(i);
    else if (c === ">") {
      if (code[i - 1] === "-") continue;
      if (code[i - 1] === "=") break;
      const from = stack.pop()!;
      known.set(from, lastIf > from ? -1 : i + 1);
    } else if (c === "(" || c === "[" || c === "{") i = brackets.end(i) - 1;
    else if (c === ":" && code[i + 1] === ":") i++;
    else if (c === "i" && code[i + 1] === "f" && !isIdentCode(code[i - 1]) && !isIdentCode(code[i + 2] ?? "")) lastIf = i;
    else if (!/[\w\x80-\uffff\s,&'*+?=]/.test(c)) break;
  }
  for (const from of stack) known.set(from, -1);
  return known.get(open)!;
}

/** The end of the item, statement or field an attribute opens, from the first character after it. */
function attributedEnd(code: string, from: number, brackets: Brackets): number {
  const angles = new Map<number, number>();
  let i = from;
  for (;;) {
    while (isSpace(code[i])) i++;
    if (code[i] !== "#" || code[i + 1] !== "[") break;
    i = brackets.end(i + 1);
  }
  // `union: u8` is a field: the word opens an item only when no `:` follows it.
  const head = /^(?:pub(?:\s*\([^)]*\))?\s+)?([a-z_]+)(?![\w\x80-\uffff])(?!\s*:(?!:))/.exec(code.slice(i, i + 200))?.[1] ?? "";
  // A declaration ends at its `;`, braces included; an item with a body ends at its `}`; a field, an
  // argument or a match arm ends at its `,`.
  const toSemicolon = /^(?:use|let|static|type)$/.test(head) || (head === "const" && !/^[^=;{]*\bfn\b/.test(code.slice(i, i + 200)));
  const item = /^(?:fn|impl|struct|enum|union|trait|mod|unsafe|async|const|extern|macro_rules)$/.test(head);
  while (i < code.length) {
    const c = code[i];
    if (c === "(" || c === "[" || c === "{") {
      i = brackets.end(i);
      // `Pattern { x } => …` and `if a { } else { }` go on after their brace.
      if (c === "{" && !toSemicolon && (item || !/^\s*(?:=>|else\b|if\b[^{};]*=>)/.test(code.slice(i, i + 200)))) return i;
    } else if (c === "<" && !item && !toSemicolon) i = Math.max(i + 1, genericsEnd(code, i, brackets, angles));
    else if (c === ";") return i + 1;
    else if (c === "," && !item && !toSemicolon) return i + 1;
    else if (c === ")" || c === "]" || c === "}") return i;
    else i++;
  }
  return i;
}

/** Is a whole file compiled for tests only (`#![cfg(test)]` at its top)? */
export function isTestOnlyText(code: string): boolean {
  return testOnlySpans(code).some(([from, to]) => from === 0 && to === code.length);
}

/** What is compiled for tests only, in order: whatever `#[cfg(test)]` or `#[cfg(all(test, …))]` opens (a
 *  module, a function, an `impl`, a field), the block or the file `#![cfg(test)]` stands in, and the test
 *  functions. */
export function testOnlySpans(code: string, brackets = bracketsOf(code)): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let covered = 0;
  for (const a of attributesOf(code, brackets)) {
    if (a.at < covered) continue; // inside what is already set aside
    const predicate = cfgPredicate(a);
    const last = a.name.slice(a.name.lastIndexOf(":") + 1);
    const forTests = predicate !== null ? requiresTest(predicate) : last === "test" || last === "rstest" || a.name === "bench";
    if (!forTests) continue;
    const block = brackets.around(a.at);
    if (!a.inner) spans.push([a.at, attributedEnd(code, a.end, brackets)]);
    else if (predicate !== null && block === -1) return [[0, code.length]];
    else if (predicate !== null && code[block] === "{") spans.push([block + 1, brackets.end(block) - 1]);
    else continue;
    covered = spans[spans.length - 1][1];
  }
  return merged(spans);
}

/** Blank spans of the text, every offset and line kept. */
export function blankSpans(code: string, spans: ReadonlyArray<readonly [number, number]>): string {
  let out = "";
  let at = 0;
  for (const [from, to] of spans) {
    if (to <= at) continue;
    out += code.slice(at, from) + code.slice(Math.max(at, from), to).replace(/[^\r\n]/g, " ");
    at = to;
  }
  return out + code.slice(at);
}

/** The value of a string literal, or null when it holds an escape this reading does not decode. */
export function literalText(src: string, [from, to]: [number, number]): string | null {
  const raw = /^r(#*)"/.exec(src.slice(from, to));
  if (raw) return src.slice(from + raw[0].length, to - 1 - raw[1].length);
  let known = true;
  const text = src.slice(from + 1, to - 1).replace(/\\(?:u\{([0-9a-fA-F_]+)\}|x([0-7][0-9a-fA-F])|([\s\S]))/g, (_, u?: string, x?: string, c?: string) => {
    if (u !== undefined || x !== undefined) {
      const point = parseInt((u ?? x)!.replace(/_/g, ""), 16);
      if (point <= 0x10ffff) return String.fromCodePoint(point);
    }
    if (c === "\\" || c === '"' || c === "'") return c;
    known = false;
    return "";
  });
  return known ? text : null;
}

/** The index of the first string literal at or after an offset. */
export const firstLiteral = (m: MaskedRust, from: number): number => lastBelow(m.literals.length, (k) => m.literals[k][0] < from) + 1;

/** The string literal written at an offset, blanks and comments skipped, or null. */
export function literalFrom(src: string, m: MaskedRust, from: number): string | null {
  const lit = m.literals[firstLiteral(m, from)];
  return lit && m.code.slice(from, lit[0]).trim() === "" ? literalText(src, lit) : null;
}
