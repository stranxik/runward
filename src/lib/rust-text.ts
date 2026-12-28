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

export const isIdentStart = (c: string): boolean => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_";
export const isIdentCode = (c: string): boolean => isIdentStart(c) || (c >= "0" && c <= "9");
export const isSpace = (c: string | undefined): boolean => c === " " || c === "\t" || c === "\n" || c === "\r";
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

/** The offset past the bracket that closes the one at `open`. */
export function groupEnd(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if ((c === ")" || c === "]" || c === "}") && --depth === 0) return i + 1;
  }
  return code.length;
}

/** The parts of a list separated by its own commas, those inside a bracket left whole. */
function splitArguments(list: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (let i = 0; i <= list.length; i++) {
    const c = list[i];
    if (c === "(" || c === "[" || c === "{") i = groupEnd(list, i) - 1;
    else if (c === "," || i === list.length) { out.push(list.slice(from, i)); from = i + 1; }
  }
  return out.map((s) => s.trim()).filter((s) => s !== "");
}

/** Does a `cfg` predicate hold only when the tests are built? `all(unix, test)` does; `any(test, feature = "x")`
 *  does not: the feature alone puts the code in a delivered build. */
function requiresTest(predicate: string): boolean {
  if (predicate.trim() === "test") return true;
  const m = /^(all|any)\s*\(([\s\S]*)\)$/.exec(predicate.trim());
  if (!m) return false;
  const parts = splitArguments(m[2]);
  return m[1] === "all" ? parts.some(requiresTest) : parts.length > 0 && parts.every(requiresTest);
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

export function attributesOf(code: string): RustAttribute[] {
  const out: RustAttribute[] = [];
  const open = /(?<![A-Za-z0-9_])#(!?)\s*\[/g;
  for (let m = open.exec(code); m; m = open.exec(code)) {
    const from = open.lastIndex;
    const end = groupEnd(code, from - 1);
    const name = /^\s*(?:unsafe\s*\(\s*)?((?:::\s*)?[A-Za-z_][A-Za-z0-9_]*(?:\s*::\s*[A-Za-z_][A-Za-z0-9_]*)*)/.exec(code.slice(from, end));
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

/** The offset past the generic arguments a `<` opens, or -1 when it reads as a comparison. */
function genericsEnd(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === "<") depth++;
    else if (c === ">") {
      if (code[i - 1] === "-") continue;
      if (code[i - 1] === "=") return -1;
      if (--depth === 0) return /\bif\b/.test(code.slice(open, i)) ? -1 : i + 1;
    } else if (c === "(" || c === "[" || c === "{") i = groupEnd(code, i) - 1;
    else if (c === ":" && code[i + 1] === ":") i++;
    else if (!/[A-Za-z0-9_\s,&'*+?=]/.test(c)) return -1;
  }
  return -1;
}

/** The end of the item, statement or field an attribute opens, from the first character after it. */
function attributedEnd(code: string, from: number): number {
  let i = from;
  for (;;) {
    while (isSpace(code[i])) i++;
    if (code[i] !== "#" || code[i + 1] !== "[") break;
    i = groupEnd(code, i + 1);
  }
  // `union: u8` is a field: the word opens an item only when no `:` follows it.
  const head = /^(?:pub(?:\s*\([^)]*\))?\s+)?([a-z_]+)\b(?!\s*:(?!:))/.exec(code.slice(i, i + 200))?.[1] ?? "";
  // A declaration ends at its `;`, braces included; an item with a body ends at its `}`; a field, an
  // argument or a match arm ends at its `,`.
  const toSemicolon = /^(?:use|let|static|type)$/.test(head) || (head === "const" && !/^[^=;{]*\bfn\b/.test(code.slice(i, i + 200)));
  const item = /^(?:fn|impl|struct|enum|union|trait|mod|unsafe|async|const|extern|macro_rules)$/.test(head);
  while (i < code.length) {
    const c = code[i];
    if (c === "(" || c === "[" || c === "{") {
      i = groupEnd(code, i);
      // `Pattern { x } => …` and `if a { } else { }` go on after their brace.
      if (c === "{" && !toSemicolon && (item || !/^\s*(?:=>|else\b|if\b[^{};]*=>)/.test(code.slice(i, i + 200)))) return i;
    } else if (c === "<" && !item && !toSemicolon) i = Math.max(i + 1, genericsEnd(code, i));
    else if (c === ";") return i + 1;
    else if (c === "," && !item && !toSemicolon) return i + 1;
    else if (c === ")" || c === "]" || c === "}") return i;
    else i++;
  }
  return i;
}

/** The block `{ … }` that holds an offset, without its braces, or the whole text at the top of the file. */
function enclosingBlock(code: string, at: number): [number, number] | null {
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    const c = code[i];
    if (c === ")" || c === "]" || c === "}") depth++;
    else if ((c === "(" || c === "[" || c === "{") && depth-- === 0) return c === "{" ? [i + 1, groupEnd(code, i) - 1] : null;
  }
  return [0, code.length];
}

/** Is a whole file compiled for tests only (`#![cfg(test)]` at its top)? */
export function isTestOnlyText(code: string): boolean {
  return testOnlySpans(code).some(([from, to]) => from === 0 && to === code.length);
}

/** What is compiled for tests only, in order: whatever `#[cfg(test)]` or `#[cfg(all(test, …))]` opens (a
 *  module, a function, an `impl`, a field), the block or the file `#![cfg(test)]` stands in, and the test
 *  functions. */
export function testOnlySpans(code: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const a of attributesOf(code)) {
    const predicate = cfgPredicate(a);
    const last = a.name.slice(a.name.lastIndexOf(":") + 1);
    const forTests = predicate !== null ? requiresTest(predicate) : last === "test" || last === "rstest" || a.name === "bench";
    if (!forTests) continue;
    if (!a.inner) spans.push([a.at, attributedEnd(code, a.end)]);
    else if (predicate !== null) {
      const block = enclosingBlock(code, a.at);
      if (block) spans.push(block);
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const s of spans) {
    const before = merged[merged.length - 1];
    if (before && s[0] <= before[1]) before[1] = Math.max(before[1], s[1]);
    else merged.push([...s]);
  }
  return merged;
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

/** The string literal written at an offset, blanks and comments skipped, or null. */
export function literalFrom(src: string, m: MaskedRust, from: number): string | null {
  const lit = m.literals.find(([start]) => start >= from);
  return lit && m.code.slice(from, lit[0]).trim() === "" ? literalText(src, lit) : null;
}
