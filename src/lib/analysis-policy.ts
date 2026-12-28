/**
 * The analysis policies the built-in analyzers read (ADR-0118), as data.
 *
 * A mission opts in by pinning one policy id in `runward/scaffold-lock.json` (`"analysis":
 * "runward-analysis/1"`). The pin is what keeps a verdict from moving between two runward versions
 * without a gesture of the mission: an entry below is never edited once released. A change to what a
 * policy refuses (a new family, a wider pattern, a narrower exclusion) is a NEW id beside the old one,
 * and a mission moves to it by changing its pin, in a diff a reviewer reads. A defect in the reading
 * itself (the code in analyze.ts) is fixed like any verdict defect: filed, and named in the changelog.
 *
 * What a policy holds: which files are read, which are set aside and why, the module classes the
 * families judge, the secret formats, and the conventions that say a file is a test. Nothing here is
 * inferred from a project; every item is a fixed declaration a reader can check against the tree.
 */

import type { PluginCapability } from "./language-plugin.js";

export interface SecretFormat {
  /** Stable id, part of the finding's check id (`secret-<id>`). */
  id: string;
  /** What the format is, in the words a finding prints. Never the value. */
  label: string;
  /** Regular-expression source, matched against the raw text of a file (comments and strings
   *  included: a key in a comment is still a key in the repository). Bounded quantifiers only. */
  pattern: string;
  /** Fixed text every match contains. A file holding none of them is not searched for this format:
   *  a speed-up that cannot change a result. */
  needles: readonly string[];
  /** A match that also matches this source is a documented example, not a credential. */
  example?: string;
}

/** Paths of a language's standard library, each covering what is under it (`std::fmt` covers
 *  `std::fmt::Display`). A path under `except` is refused though its module is in `allowed`. */
export interface CoreLibrary {
  allowed: readonly string[];
  except: readonly string[];
}

export interface AnalysisPolicy {
  id: string;
  /** Extensions the families read as JavaScript or TypeScript source. */
  analysedExtensions: readonly string[];
  /** Extensions of other languages: counted under `notAnalyzed`, never judged. */
  otherLanguages: Readonly<Record<string, string>>;
  /** Extensions read for secrets only (configuration text). */
  configExtensions: readonly string[];
  /** File names never read: lock files hold integrity hashes and registry URLs, not code. */
  skippedFileNames: readonly string[];
  /** A file above this size is counted under `notAnalyzed`, never read. */
  maxFileBytes: number;
  /** Directory names set aside at any depth: installed dependencies and version-control metadata. */
  excludedDirectories: readonly string[];
  /** Directory names set aside only at the project root or beside a `package.json`: build output.
   *  Anywhere else (a `src/build/` directory) they are read like any directory. */
  buildOutputDirectories: readonly string[];
  /** Build output set aside beside a manifest of another ecosystem: the directory names, by manifest name. */
  buildOutputBeside?: Readonly<Record<string, readonly string[]>>;
  /** A file is a test when its name matches one of these (basename), when it sits under a directory
   *  named in `testDirectories`, or under `__tests__`. The conventions of node:test, Jest and Vitest. */
  testFileNames: readonly string[];
  testDirectories: readonly string[];
  /** Imports that are the test framework, not the code under test. A browser or HTTP driver
   *  (Playwright, supertest) is not one: it reaches the delivery. */
  testFrameworkModules: readonly string[];
  /** Node.js built-in modules. In the domain core, every one is refused unless the mission
   *  allows it; these two lists name the ones that are a capability wherever they are imported. */
  builtinModules: readonly string[];
  processExecutionModules: readonly string[];
  codeExecutionModules: readonly string[];
  /** Refused in the domain core as the `network` capability. */
  networkModules: readonly string[];
  /** The language plugins that read the code under this policy, by id (ADR-0133, ADR-0134). Absent: the
   *  JavaScript/TypeScript reading alone, which is what `runward-analysis/1` was released with. */
  plugins?: readonly string[];
  /** ADR-0133: per-language builtin or external modules that open a capability, keyed by plugin id.
   *  The plugin supplies the path; the shared capability family judges it against this table. A key covers
   *  what is under it, and a whole module or a glob opens what the types listed right under it open: with
   *  `std::process::Command` listed, `use std::process::*` spawns and `std::process::exit` does not. */
  languageCapabilities?: Readonly<Record<string, Readonly<Record<string, PluginCapability>>>>;
  /** ADR-0134: the standard library the domain core may use with no row in `runward/analysis.md`,
   *  because it does not reach outside the process, keyed by plugin id. */
  coreLibrary?: Readonly<Record<string, CoreLibrary>>;
  secretFormats: readonly SecretFormat[];
  /** Hosts whose credentials in a URL are a local or documentation placeholder. */
  placeholderHosts: readonly string[];
}

/** The policy a new mission is born with (ADR-0118 decision 4). An existing mission keeps its pin. */
export const DEFAULT_ANALYSIS_POLICY = "runward-analysis/2";

const POLICY_1: AnalysisPolicy = {
  id: "runward-analysis/1",
  analysedExtensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
  otherLanguages: {
    ".py": "Python", ".go": "Go", ".rs": "Rust", ".java": "Java", ".kt": "Kotlin", ".kts": "Kotlin",
    ".scala": "Scala", ".rb": "Ruby", ".php": "PHP", ".cs": "C#", ".fs": "F#", ".swift": "Swift",
    ".c": "C", ".h": "C", ".cc": "C++", ".cpp": "C++", ".hpp": "C++", ".m": "Objective-C",
    ".ex": "Elixir", ".exs": "Elixir", ".clj": "Clojure", ".dart": "Dart", ".lua": "Lua",
    ".sh": "shell", ".vue": "Vue component", ".svelte": "Svelte component",
  },
  configExtensions: [".json", ".jsonc", ".yml", ".yaml", ".toml", ".ini", ".properties", ".cfg", ".conf", ".xml"],
  skippedFileNames: ["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock"],
  maxFileBytes: 1_000_000,
  excludedDirectories: ["node_modules", ".git", ".hg", ".svn"],
  buildOutputDirectories: ["dist", "build", "out", "coverage", ".next", ".nuxt", ".svelte-kit", ".turbo", ".cache",
    ".parcel-cache", ".output", ".vercel", ".stryker-tmp", "storybook-static"],
  testFileNames: [
    "^.+[._-](?:test|spec)\\.[cm]?[jt]sx?$",
    "^(?:test|spec)\\.[cm]?[jt]sx?$",
    "^test-.+\\.[cm]?[jt]sx?$",
  ],
  testDirectories: ["test", "tests", "__tests__"],
  testFrameworkModules: ["node:test", "test", "node:assert", "node:assert/strict", "assert", "assert/strict",
    "vitest", "jest", "@jest/globals", "mocha", "chai", "ava", "tap", "uvu", "uvu/assert", "expect"],
  builtinModules: ["assert", "async_hooks", "buffer", "child_process", "cluster", "console", "constants", "crypto",
    "dgram", "diagnostics_channel", "dns", "domain", "events", "fs", "http", "http2", "https", "inspector", "module",
    "net", "os", "path", "perf_hooks", "process", "punycode", "querystring", "readline", "repl", "sqlite", "stream",
    "string_decoder", "sys", "test", "timers", "tls", "trace_events", "tty", "url", "util", "v8", "vm", "wasi",
    "worker_threads", "zlib"],
  processExecutionModules: ["child_process"],
  codeExecutionModules: ["vm"],
  networkModules: ["http", "https", "http2", "net", "tls", "dgram", "dns"],
  secretFormats: [
    { id: "model-api-key", needles: ["sk-"], label: "model provider API key (sk-live/sk-proj/sk-ant/sk-svcacct/sk-admin)",
      pattern: "\\bsk-(?:live|proj|ant|svcacct|admin)-[A-Za-z0-9_-]{20,200}" },
    { id: "openai-legacy-key", needles: ["T3BlbkFJ"], label: "model provider API key (legacy format)",
      pattern: "\\bsk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}\\b" },
    { id: "stripe-live-key", needles: ["k_live_"], label: "payment provider live key (sk_live/rk_live)",
      pattern: "\\b[sr]k_live_[0-9a-zA-Z]{20,200}" },
    { id: "aws-access-key", needles: ["AKIA", "ASIA"], label: "cloud access key id (AKIA/ASIA)",
      pattern: "\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b", example: "EXAMPLE$" },
    { id: "github-token", needles: ["ghp_", "gho_", "ghu_", "ghs_", "ghr_"], label: "forge token (ghp_/gho_/ghu_/ghs_/ghr_)",
      pattern: "\\bgh[pousr]_[A-Za-z0-9]{36,255}\\b" },
    { id: "github-fine-grained-token", needles: ["github_pat_"], label: "forge fine-grained token (github_pat_)",
      pattern: "\\bgithub_pat_[A-Za-z0-9_]{60,255}\\b" },
    { id: "slack-token", needles: ["xox"], label: "chat workspace token (xoxb/xoxa/xoxp/xoxr/xoxs)",
      pattern: "\\bxox[abprs]-[A-Za-z0-9-]{10,250}" },
    { id: "npm-token", needles: ["npm_"], label: "package registry token (npm_)",
      pattern: "\\bnpm_[A-Za-z0-9]{36}\\b" },
    { id: "google-api-key", needles: ["AIza"], label: "cloud API key (AIza)",
      pattern: "\\bAIza[0-9A-Za-z_-]{35}\\b" },
    { id: "private-key-block", needles: ["PRIVATE KEY"], label: "PEM private key block",
      pattern: "-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----" },
    { id: "url-credentials", needles: ["://"], label: "URL with an embedded user name and password",
      pattern: "\\b[a-z][a-z0-9+.-]{1,20}://[^\\s:@/\"'`<>]{1,64}:[^\\s@/\"'`<>]{1,128}@[^\\s/\"'`<>:]{1,253}" },
  ],
  placeholderHosts: ["localhost", "127.0.0.1", "0.0.0.0", "::1", "example.com", "example.org", "example.net"],
};

/**
 * ADR-0134: what the domain core may use of the Rust standard library with no allowance row. Values,
 * types and traits only: no clock, no thread, no input or output, no randomness, no process, no file.
 * Named by the `std` path; `core::` and `alloc::` are read as the same module. A module that mixes both
 * kinds is left out whole, or listed item by item where the item is plainly a value (`Duration`, `Arc`).
 * What is left out and why is in the record, module by module.
 */
const RUST_CORE_LIBRARY: CoreLibrary = {
  allowed: [
    // Values, text and numbers.
    "std::array", "std::ascii", "std::char", "std::num", "std::option", "std::primitive", "std::result",
    "std::slice", "std::str", "std::string", "std::vec",
    "std::f32", "std::f64", "std::i8", "std::i16", "std::i32", "std::i64", "std::i128", "std::isize",
    "std::u8", "std::u16", "std::u32", "std::u64", "std::u128", "std::usize",
    // Traits and the types that carry them.
    "std::any", "std::borrow", "std::clone", "std::cmp", "std::convert", "std::default", "std::error", "std::fmt",
    "std::future", "std::hash", "std::iter", "std::marker", "std::ops", "std::prelude",
    // Memory the process already holds.
    "std::boxed", "std::cell", "std::collections", "std::mem", "std::pin", "std::rc",
    // Single items of modules left out: a length of time is not a clock, a shared pointer is not a lock, an
    // address opens no connection (what resolves a name, `ToSocketAddrs`, is left out).
    "std::time::Duration", "std::sync::Arc", "std::sync::Weak",
    "std::net::IpAddr", "std::net::Ipv4Addr", "std::net::Ipv6Addr",
    // Macros that build a value, check one, or name the source. `std::panic!` is not the module `std::panic`.
    "std::assert", "std::assert_eq", "std::assert_ne", "std::assert_matches", "std::cfg", "std::column", "std::compile_error",
    "std::concat", "std::concat_bytes", "std::concat_idents", "std::debug_assert", "std::debug_assert_eq", "std::debug_assert_ne",
    "std::debug_assert_matches", "std::file", "std::format", "std::format_args",
    "std::line", "std::matches", "std::module_path", "std::panic!", "std::stringify", "std::todo", "std::try", "std::unimplemented",
    "std::unreachable", "std::write", "std::writeln",
  ],
  // Each draws its keys from the operating system.
  except: ["std::hash::RandomState", "std::collections::hash_map::RandomState"],
};

/** ADR-0134: everything `runward-analysis/1` holds, plus the Rust reading of ADR-0133. */
const POLICY_2: AnalysisPolicy = {
  ...POLICY_1,
  id: "runward-analysis/2",
  plugins: ["javascript", "rust"],
  buildOutputBeside: { "Cargo.toml": ["target"] },
  languageCapabilities: {
    rust: {
      "std::net": "network",
      // What starts a process, and what holds one. `ExitCode`, `Termination`, `exit`, `abort` and `id` do neither.
      "std::process::Command": "process-execution", "std::process::CommandArgs": "process-execution",
      "std::process::CommandEnvs": "process-execution", "std::process::Child": "process-execution",
      "std::process::ChildStdin": "process-execution", "std::process::ChildStdout": "process-execution",
      "std::process::ChildStderr": "process-execution", "std::process::Stdio": "process-execution",
      "std::os::unix::process": "process-execution", "std::os::windows::process": "process-execution",
      "std::os::linux::process": "process-execution",
      "std::env": "environment", "std::option_env": "environment",
      // The macros, which `core` has too. `core::net` has none of the sockets of `std::net`, and is not listed.
      "core::env": "environment", "core::option_env": "environment",
      // External crates that open the network, judged as imports (not invisible).
      "tokio": "network", "reqwest": "network", "hyper": "network",
    },
  },
  coreLibrary: { rust: RUST_CORE_LIBRARY },
};

/** Every policy this version ships, by id. Frozen: an entry is never edited once released, and
 *  test/unit/analysis-policy.test.js holds the digest of each released one. */
export const ANALYSIS_POLICIES: Readonly<Record<string, AnalysisPolicy>> = Object.freeze({
  [POLICY_1.id]: Object.freeze(POLICY_1),
  [POLICY_2.id]: Object.freeze(POLICY_2),
});
