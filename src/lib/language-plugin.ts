/**
 * ADR-0133: the language-neutral seam of the built-in analyzers.
 *
 * A language plugin is a deterministic, offline reading of source text at rest (ADR-0054 /
 * `ANALYSIS_NON_SCOPE`): it runs nothing and calls no model. For the language it owns, it declares
 * which files it reads and produces the facts the families of `analyze.ts` judge. The families read
 * facts; they never read a language's text directly. The JavaScript/TypeScript reading already in
 * `analyze.ts` is the reference implementation behind this same interface, and the Rust plugin is
 * the first non-JavaScript inhabitant: the seam is written against two languages from the first
 * change, so it cannot come out Rust-shaped.
 *
 * The types here are the contract. A second non-JavaScript language lands as one more plugin, one
 * change, without touching the family logic. Fields marked "JS/TS only" are the reference plugin's
 * own facts; a plugin that does not have them omits them, and the families read them with a default.
 */

/** The capabilities the boundary family judges, wherever they are reached. */
export type PluginCapability = "code-execution" | "process-execution" | "computed-import" | "network" | "environment";

/** A name a file exports, or declares without exporting (Rust: `pub` vs private). */
export interface PluginSymbol {
  name: string;
  exported: boolean;
}

/** What a module specifier names, for the boundary family. `alias` is JS/TS only. */
export type PluginImportKind = "relative" | "absolute" | "builtin" | "alias" | "package";

/** One name a file takes from a module. */
export interface PluginImportName {
  name: string;
  /** JS/TS only: whether the name is imported as a type only (no runtime link). Rust omits it. */
  type?: boolean;
}

/** One import a file makes: the specifier, the file it resolves to, the names it takes. */
export interface PluginImport {
  /** The module specifier as written (`./x`, `node:fs`, `crate::domain`, `std::net`). */
  spec: string;
  /** The project-relative file it resolves to, or null when it resolves nowhere in the tree. */
  target: string | null;
  /** The resolution attempts (the file and its guessed forms), for the "inside the core" judgment. */
  candidates: string[];
  /** The names the file takes from the module (the last path segment for Rust `use a::b::c`). */
  names: PluginImportName[];
  /** JS/TS only: whether the import is type-only: it binds no runtime value and links nothing. */
  typeOnly?: boolean;
  /** 1-based line of the import, for findings. */
  line: number;
  /** How the import is written, for the wording of a boundary finding. `require` is JS/TS (CommonJS). */
  how: "static" | "dynamic" | "require";
  /** What the specifier names. */
  kind: PluginImportKind;
  /** The bare module name for `builtin` (`child_process`, `std::net`) or the package name for `package`
   *  (`zod`, `serde`). */
  module: string;
  /** For a builtin import that is itself a capability, which one: the boundary family skips it, the
   *  capability family already said it. The shared capability family sets it from the policy table. */
  capability: PluginCapability | null;
  /** JS/TS only: a builtin module that is a network module but is not read as opening it (a table of
   *  constants): the boundary family's builtin refusal still honours a `network` allowance. */
  networkModule?: boolean;
  /** How to name an external module this import reaches, for the wording of a boundary finding
   *  (`the Node.js built-in`, `the Rust standard library module`). */
  externalLabel?: string;
  /** For a language whose paths name items (Rust), every full path the import takes, a trailing `::*` for a
   *  glob and a trailing `!` for a macro (`std::time::Duration`, `std::env!`, `serde::de::Visitor`): a policy
   *  and an allowance can tell the items of one module apart. */
  paths?: string[];
  /** The reader could not settle the whole path, and discloses it as a gap. With a `target`, the file it
   *  leads to is known and only the name is not: the boundary is judged. With none, nothing is. */
  unsettled?: boolean;
  /** A module the file declares at its ordinary place (Rust: `mod x;`), not a use of it: outside the core it
   *  is disclosed, never refused, since a crate root has to declare the modules of both sides. */
  declares?: boolean;
  /** The module is reached by a path written in full, with no import declaration (Rust:
   *  `reqwest::get(…)`). A finding already made for the module in the file is not made twice. */
  qualified?: boolean;
}

/** A capability signal the file opens. The family judges it against the allowances and the core. */
export interface PluginCapabilitySignal {
  capability: PluginCapability;
  line: number;
  /** The mechanism, for the message: `a require call`, `a fetch call`, `calls eval`. */
  what: string;
  /** The specifier, when the signal is an import (for the import allowance). */
  spec?: string;
  /** The full paths that open it, when the reader gives them (`PluginImport.paths`). */
  paths?: string[];
  /** The module name, when the signal is an import (for the import allowance). */
  module?: string;
  /** How the import is written, when the signal is an import. */
  how?: "static" | "dynamic" | "require";
  /** Whether the import statement is written as type-only, when the signal is an import. */
  typeOnly?: boolean;
  /** Whether the signal comes from a path written in full, with no import declaration. */
  qualified?: boolean;
}

/** A test case a file declares. */
export interface PluginTest {
  /** The case name, or null when it is computed at run time. */
  name: string | null;
  skipped: boolean;
  /** The case body (masked), or null when the reader does not settle it. */
  body: string | null;
  line: number;
}

/** A star re-export (`export * from`, `pub use a::*`): the specifier and its resolved target. */
export interface PluginReExport {
  spec: string;
  target: string | null;
}

/** One construction a reader does not settle, disclosed with a stable id the families can key on. */
export interface PluginGap {
  /** Stable id (`cfg-gated`, `macro-rules`, `unresolved-crate-import`, …). */
  id: string;
  /** What the reader did not settle, in the words a disclosure prints. */
  what: string;
  /** Whether the gap bears on the domain core's boundary alone: disclosed for a core file only. */
  coreOnly?: boolean;
}

/** The checks the cited-symbol family runs over a cited symbol, per language. */
export type SymbolCheck = "presence" | "placeholder" | "empty-body";

/** The facts one file yields to the families. */
export interface PluginFile {
  /** Project-relative path, `/`-separated. */
  rel: string;
  /** Raw text, comments and strings included: the secret family reads it. */
  text: string;
  /** The names the file exports, each with whether it is exported (Rust: `pub` vs private). */
  symbols: PluginSymbol[];
  /** Star re-exports, whose targets' exported names this file re-exports (the `default` name
   *  excluded, as JavaScript reads it). */
  reExports: PluginReExport[];
  /** JS/TS only: files whose exported names this file re-exports whole (a declaration file), the
   *  `default` name included. */
  declarations?: string[];
  /** True when the file's exported set is not settled (CommonJS, a glob this reader cannot follow):
   *  the linkage family never refuses against it. */
  exportsOpen: boolean;
  /** The imports the file makes. */
  imports: PluginImport[];
  /** The capability signals the file opens (none for a test). The shared capability family fills
   *  the ones it classifies from `imports` against the policy table. */
  capabilities: PluginCapabilitySignal[];
  /** Whether the file is a test, and the cases it declares. */
  test: boolean;
  tests: PluginTest[];
  /** Names present as code (identifiers outside comments and strings), or null when the plugin
   *  cannot say. */
  codeNames: Set<string> | null;
  /** What the reader did not settle. A file is wholly read exactly when this list is empty; every
   *  gap is disclosed as its own `notAnalyzed` entry, never silently treated as read. */
  gaps: PluginGap[];
}

/** What a plugin needs from the reading to produce facts: the tree, never a model. */
export interface PluginContext {
  /** Is a project-relative path a delivered, analysed file of this language? */
  exists(rel: string): boolean;
  /** The facts of another delivered file (memoized by the family), or null. */
  read(rel: string): PluginFile | null;
  /** The text of another delivered, analysed file, or null: for a plugin that needs one fact of it
   *  without the reading order showing (two files that import each other). */
  source?(rel: string): string | null;
  /** Every delivered, analysed file of this language, for a plugin whose modules are declared by other files. */
  files?(): readonly string[];
  /** The text of a delivered configuration file (Rust: the `Cargo.toml` that names the package), or
   *  null when the tree delivers none there. */
  config?(rel: string): string | null;
}

/** The contract of one language plugin (ADR-0133 decision 2). */
export interface LanguagePlugin {
  /** Stable id, e.g. `javascript`, `rust`. */
  id: string;
  /** The language name a disclosure prints, e.g. `JavaScript and TypeScript`, `Rust`. */
  language: string;
  /** The extensions it owns as source, lowercased with a dot. */
  sourceExtensions: readonly string[];
  /** The extensions it owns as configuration (read for secrets only). */
  configExtensions: readonly string[];
  /** Whether a file is a test of this language: by its path, or by what the tree says of it. */
  isTest(rel: string, ctx: PluginContext): boolean;
  /** The cited-symbol checks this language's reader supports. `presence` is every plugin's; the
   *  `placeholder` and `empty-body` heuristics are the reference plugin's and may be absent: the
   *  family discloses what it skipped instead of silently claiming it checked. */
  symbolChecks: readonly SymbolCheck[];
  /** Read one file's text into the facts the families judge. Deterministic and offline. */
  read(rel: string, text: string, ctx: PluginContext): PluginFile;
}
