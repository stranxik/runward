# ADR-0134: a released analysis policy is restored, Rust is read under a new one, with a list of the standard library the core may use

**Date**: 2026-12-28
**Status**: accepted (2026-12-28) — ratified by the maintainer in chat on 2026-12-28. It repairs a breach of ADR-0118 decision 3 that no release carries, and adds
`runward-analysis/2`. Non-constitutional: it edits no accepted record and does not touch the zero-network,
zero-LLM gate (ADR-0001).
**Deciders**: the maintainer, ratified in chat on 2026-12-28, the list of decision 4 as proposed, its doubtful lines
shown to them (`HashMap`, `Arc`, `future`, `any`, `hint`, `SocketAddr`, `println!`, `dbg!`, `include_str!`). Proposed by an agent session: under ADR-0088 decision 4 the
maintainer is the single accountable person, and the agent's writing is disclosed throughput, not independent
review.
**Method**: the build of the tag `v0.47.0` and the build of this tree, run on the same trees and compared
(below); the reading run on the 118 published crates of a local cargo registry, which compile, so a broken
link reported in one is false. Read: `src/lib/analysis-policy.ts`, `analyze.ts`, `language-plugin.ts`,
`rust-reader.ts`, `rust-modules.ts`, `rust-text.ts`, `evidence-levels.ts`, `src/commands/init.ts`, `update.ts`.
**Relates to**: [ADR-0118](ADR-0118-built-in-analyzers-read-the-delivered-code-against-what-the-mission-declares-under-a-policy-it-pins.md)
(decision 3, a released policy is never edited; decision 4, what a new mission pins),
[ADR-0133](ADR-0133-language-neutral-analyzer-interface-rust-first.md) (the Rust reading this moves to its own
policy), [ADR-0124](ADR-0124-one-bar-for-a-decision-record-a-linkage-family-for-cited-files-the-seal-over-the-decisions-the-manifests-name-and-a-deleted-uncited-test-refused-only-where-declared.md)
(the rule applied once already), [ADR-0119](ADR-0119-three-levels-of-proof-and-one-required-level-each-row-says-whether-its-evidence-is-re-derived-attested-or-declared.md)
(the language fallback).

## Context

**A released entry was edited.** `runward-analysis/1` shipped in 0.47.0. ADR-0118 decision 3 says a released
entry is never edited: a change to what a policy refuses is a new id beside the old one, and a mission moves
by changing its pin. The reason is that an upgrade of runward must not turn a mission red without a gesture of
that mission. ADR-0118's note of 2026-11-06 states the rule for a family added before the release: "had it
shipped, the family would have been `runward-analysis/2`". Pull request #546, which implements ADR-0133, added
`languageCapabilities` to `runward-analysis/1` after the release, and gave every policy the Rust plugin. A
mission pinned on `/1` with `.rs` files in its core would have had them judged after an upgrade, with no line
of its own changed. #546 is on `main`. **Nothing was published with it**: 0.47.0 on npm does not contain it, so
no mission outside this repository's own tree has been read that way.

**What else had moved under `/1`.** The two builds were compared on 2,546 trees: every Node.js built-in the
policy names or a sample of paths in eleven import forms, cited symbols, declaration files, other languages,
and the source of this repository and of its installed dependencies. Besides Rust, #546 had changed three
things: the core was refused a type-only import of `child_process` or `vm` (`import type { ChildProcess }`),
which 0.47.0 does not report; an export set crossing a declaration file that re-exports its own JavaScript file
was no longer settled, so a missing name passed; and the disclosure of an unread language had other words.

**Rust paths in full were half read.** `std::fmt::Display` written in full was disclosed while
`use std::fmt::Display` was refused. `crate::adapters::x()` in the core was neither judged nor disclosed,
while `use crate::adapters::x` was refused. And the `use` reading refused valid Rust: on the 118 crates, each
one's whole `src/` declared as the core, it reported 2,086 names not exported and 1,036 imports outside the
core. All are false: an enum's variants, a parent's private item, an inline module, `mod x; use x::Y;`.

**A core cannot be written without the standard library.** In Rust, implementing `Display` is
`std::fmt`, a map is `std::collections`, an order is `std::cmp`. With each refused until the mission writes a
row, `runward/analysis.md` fills with rows that say nothing, and the row that matters is hard to see.

## Decision

1. **`runward-analysis/1` is what 0.47.0 released.** Its entry has the bytes of the tag. It reads JavaScript and
   TypeScript; `.rs` files are under `notAnalyzed` with 0.47.0's words, and the language fallback names Rust.
   The three other changes above are undone. A policy names the plugins that read under it (`plugins`); one
   that names none has the JavaScript and TypeScript reading alone, so a plugin that ships later reads
   nothing until a policy names it.

2. **`runward-analysis/2` is `/1`, plus the Rust reading of ADR-0133, plus decision 4's list.** Its
   JavaScript and TypeScript reading is the same.

3. **A machine holds the rule, for the table and for the reading.** `test/unit/analysis-policy.test.js` keeps two
   digests per released policy: its table, and its findings on the recorded trees of
   `test/fixtures/analysis-corpus.json`. The table alone is not enough: what `/2` refuses is mostly decided by the
   code that reads Rust. An edit of either reddens the test, and so does a release whose changelog names a policy
   without its digests. The findings and the disclosures of the current policy are recorded in the same file, and
   move only when `scripts/record-analysis-corpus.mjs` records them again.
   - **After release, a change that alters the findings of a delivered tree is a new id**, whether it edits the
     table or the reader, and whether it adds a finding or removes one.
   - **A fix for a crash or a hang is not**: that tree had no verdict. Neither is a change of a finding's words. The
     disclosures are held with the findings, since one that goes leaves a silence.

4. **The standard library a Rust core may use with no row** (`coreLibrary`). The criterion: the module holds
   values, types and traits, and nothing in it reaches a clock, a thread, input or output, a source of
   randomness, the operating system or another process. A module that mixes both is left out whole, unless an
   item of it is plainly a value: the reading knows the full path, so it can tell `std::time::Duration` from
   `std::time::Instant`.

   | Allowed | |
   |---|---|
   | Values, text, numbers | `array` `ascii` `char` `num` `option` `primitive` `result` `slice` `str` `string` `vec`, and the modules of the numeric types (`f64::consts`) |
   | Traits and their types | `any` `borrow` `clone` `cmp` `convert` `default` `error` `fmt` `future` `hash` `iter` `marker` `ops` `prelude` |
   | Memory the process holds | `boxed` `cell` `collections` `mem` `pin` `rc` |
   | Single items | `time::Duration`, `sync::Arc`, `sync::Weak`, `net::IpAddr`, `net::Ipv4Addr`, `net::Ipv6Addr` |
   | Macros | those that build or check a value or name the source: `format` `write` `matches` `assert` `assert_matches` `panic!` `todo` and their kin |

   | Left out | Why |
   |---|---|
   | `time` | `Instant::now` and `SystemTime` are clocks. `Duration` alone is a value |
   | `sync` | locks, channels, atomics and `Once` exist for several threads. `Arc` and `Weak` count references and start nothing: a core holds its ports as `Arc<dyn Port>` |
   | `thread`, `task` | threads; `Waker` and `Context` belong to an executor |
   | `io` | `stdin`, `stdout`. `io::Error` too: it reads the system's last error, and a port that returns it lets the adapter show through |
   | `path` | `Path::exists`, `metadata` and `canonicalize` read the disk, by a method call the reading does not see |
   | `ffi`, `os`, `arch`, `simd` | foreign code, the operating system, the processor |
   | `alloc`, `ptr` | the global allocator; volatile reads and writes, made for device memory |
   | `panic`, `backtrace` | a hook shared by the whole process; reading symbols and the environment |
   | `hint` | `spin_loop` waits for another thread. The rest is harmless, and rare in a core: left out by doubt |
   | `random`, and `RandomState` in `hash` and `collections::hash_map` | keys drawn from the operating system |
   | `fs` | the disk |
   | `net` | sockets, and `ToSocketAddrs`, which resolves a name: the network capability. The three address types are values. `SocketAddr` is one too, and is left out by doubt: it implements `ToSocketAddrs` |
   | `env`, and the macros `env!` and `option_env!` | the environment capability. The macros read the environment of the build, and the finding says so: the value is fixed when the crate is compiled |
   | `process` | what starts a process or holds one is the process-execution capability, in any file: `Command`, `Child`, `Stdio` and their kin, and `std::os::{unix,windows,linux}::process`. `ExitCode`, `ExitStatus`, `Output`, `Termination`, `exit`, `abort` and `id` start nothing: they are an ordinary module left out, refused in the core and free elsewhere |
   | `print!`, `println!`, `eprint!`, `eprintln!`, `dbg!`, `include_str!`, `include_bytes!`, `thread_local!`, `is_x86_feature_detected!` and its kin | output, files read by the build, threads, the processor |

   The macros are judged written bare, by their `std::` path, through a prelude or under another name. A macro
   of the same name that the crate defines hides the standard one, and so does a `use` that can bring one. A
   module, a type or a function of that name does not: after `use super::env;`, `env!("HOME")` is the standard macro.
   In the same way, a macro or a function named `reqwest` does not hide the crate that `reqwest::get` names.
   `#[doc = include_str!("…")]` is documentation, and is not judged.

   Known and accepted: `HashMap::new()` seeds its keys at random, so its order of iteration differs from one
   run to the next. `collections` stays in the list, since refusing the language's map would empty the list of
   its purpose; a core that needs a stable order takes `BTreeMap`.

5. **One answer per path, however it is written.** `use std::x::Y`, `std::x::Y` in full, `use std::x;` then
   `x::Y`, `use std as s;` then `s::x::Y`, a prelude, and the `core::` and `alloc::` spellings give one answer:
   allowed, `core-import-builtin`, or the capability the item opens.
   - **A bare `use` of a module** (`use std::time;`) is judged by what the file reaches through it:
     `time::Duration` is free, `time::Instant` is refused, at the line that says it. The `use` itself is refused
     when it is `pub`, when nothing in the file goes through it, or when a `macro_rules!` body names it.
   - **An allowance row covers what it names.** `std::path::PathBuf` allows that item and not `Path`; `std::path`
     allows the module, its glob and its re-export; `std::env!` allows the macro and not the module. Two items
     of one `use` may have two rows. `core::` and `alloc::` name the `std` path. A row `std` allows nothing. The
     same holds for a package: `serde` allows the crate, `serde::Serialize` that item, `tokio::sync` that module.

   - **A crate that opens the network is one finding**, the network's, as a built-in that does is: `network` for
     `reqwest::get`, not `core-import-package` beside it. A row that allows the capability alone leaves the
     package to its own row.

6. **`crate::`, `super::` and `self::` paths are judged in full like their `use`.** One walk serves both, down to
   the deepest delivered file, the rest naming an item of it. The module tree comes from the `mod` declarations
   of the delivered files. A literal `#[path = "…"]` is followed and wins over the ordinary place, alone or in a
   `cfg_attr`. In a package of the 2015 edition, `use domain::x` starts at the crate root.
   - **Refused**, as `core-import-outside`: a path that ends on a delivered file outside the core, whether or not
     the item's name is settled (a glob re-export, a derived name); a `#[path = "…"]` or `include!("…")` whose
     literal names a file outside the core; a macro that a delivered file outside the core defines.
   - **Disclosed, not judged**, each under its own entry of `notAnalyzed`: a module that is not delivered; a path
     that climbs above the crate root; a path in a macro's arguments that does not resolve; a name that reaches
     a crate through a glob, or that a macro may have made; a macro whose definition is not found, or that
     several files define; a 2015-style path when the manifest is missing or leaves its edition to the workspace;
     a derive no path names; a `use` with no `;` in a macro's arguments; a path written as text in an attribute
     (`#[serde(with = "crate::x")]`); every
     `include!`, since the included text is not read as part of the file; and `mod x;` for a file outside the
     core at its ordinary place, since a crate root declares the modules of both sides and what it uses of them
     is judged.
   - **A file past the bound is not read, and disclosed as such**: inline modules or a `use` tree more than 256
     deep, more than 64 different `use` of one name in one module, or names that lead to each other for more steps than the file's
     length allows. The rest of the tree is judged. Names that lead to each other in a loop are followed 64 steps and
     then left open. No file of the registry passes the bound.
   - **Whether the item exists** is asked of a `use` only, and only when the target makes its names in plain
     sight. A glob re-export, an item-level macro, an attribute macro (`#[automock]`) or a derive outside the
     language's own can make a name: the missing one is then disclosed. The standard derives, and
     `Serialize`, `Deserialize` and `Error`, write implementations and no name, so the check holds under them.

7. **A Rust test file is recognised by its declaration.** It is a test when every declaration that leads to it
   compiles for the tests only (`#[cfg(test)] mod tests;`, a module inside one, an inner `#![cfg(test)]` at the
   top of the file), or when it is in the `tests/` directory of a package, beside its `Cargo.toml`. A module
   called `tests` that the build compiles is code, and is judged. A file that a test borrows by `#[path]` stays
   what the build makes of it: when nothing else declares it, a file under `src/`, or in the directory of a root the
   manifest names, is code (a macro can declare it), and any other is a helper of the tests.
   - A predicate counts as test-only when it cannot hold without `test`: `all(unix, test)` does,
     `any(test, feature = "testing")` does not. **Code under the latter is judged**: a feature can bring it into
     a build. The file is disclosed as feature-gated.
   - A predicate nested more than 32 deep counts as not test-only: the code is judged.
   - An inner attribute covers the module it stands in, never the file around it.
   - `target/` beside a `Cargo.toml` is build output and is not read, under `/2` only.

8. **A new mission and the example pin `/2`** (ADR-0118 decision 4). An existing mission keeps its pin;
   `update` never changes it. A mission on `/1` moves by editing the line in `runward/scaffold-lock.json`.
   runward's own lock pins no analysis policy, and this record does not change that.

## Consequences

- **Measured, `/1`**: of the 2,546 trees, 2,545 read identically under 0.47.0 and this tree. The other pins an
  id neither ships, and its message now lists two policies.
- **Measured again after the review of 2026-12-28, `/1`**: 213 trees (this repository's sources, installed
  packages, Rust crates; 4,065 files analysed), read by the build of `v0.47.0` and by this tree: no difference.
- **Measured, `/2`**, on the final code. Each of the 118 crates is copied, its `.rs` files and its `Cargo.toml`
  only, and read alone. With its whole `src/` as the core: the 3,122 false findings of the first `use` reading are
  gone, no name is reported as not exported, and two imports are outside the core, both true (an
  `include!("../data/mod.rs")`). With the first directory of `src/`, in alphabetical order, as the core
  (`src/<directory>/**`, 58 crates have one): 896 imports outside it, against 786 before the review. The added ones
  were read from their messages, with a sample of the sources: macros defined outside, modules placed by
  `#[path]`, glob re-exports.
- **Measured again after the final review of the same day**, same method, before and after its fixes. The 896 and the
  two are the same. 119 findings `core-import-package` go, each beside a `network` one for the same crate; 43 false
  ones go, made of the text after a `use` that ends no declaration (`Token![use]`, `quote! { use #x … }`); four come,
  all true: two `include_bytes!` written after a `:`, and two imports of `no_panic` in files that a test borrows by
  `#[path]`. All 118 are read in 6 to 8 seconds, the longest in under 1.5.
- **Accepted: a crate path that does not resolve is disclosed, no longer refused.** `use crate::gone::x` was a
  finding. The reading cannot tell it from a module placed by `#[path]`, and code that names a missing module
  does not compile.
- **Accepted: two policies to keep.** `/1` stays shipped as long as a mission can pin it.
- **What stays unseen, with no line in the report.** A method reaches outside with no path (`path.exists()` on
  a value handed to the core). The code a procedural macro or a derive writes. Inside a file that is read, an
  item reached through a type or a trait of a package a row allows.
- **What stays unseen, and is disclosed.** The body of a `macro_rules!`, the text an `include!` brings in, the
  code `build.rs` generates.
- **What the reading trusts.** An attribute whose path ends in `test` (`#[tokio::test]`) marks a test: an
  attribute macro of that name that is not one would hide its function.
- **What the reading can still get wrong.** A `use` inside a function is read as its module's: when it renames a
  name the module also has, both meanings are judged. A derive that shares its name with one of the listed
  derives and does
  make a name reads as not exported: a possible false red, seen in none of the 118 crates.
- **Process execution means the standard library's.** `tokio::process` is reported as an import of `tokio`, a
  package and a network capability in the core, and as nothing outside it.
- **A re-export at the crate root is the root's.** `use crate::Error` reads as an import of `lib.rs`, outside
  the core when the territory leaves `lib.rs` out, even if `Error` is declared in the core. JavaScript barrels
  are read the same way.

## Alternatives discarded

- **Keep editing `runward-analysis/1`, since nothing was published.** The entry was: `/1` is in 0.47.0. The next
  release would redden missions that changed nothing, and the pin would stop meaning anything.
- **No default list; each mission writes its rows.** This is the strictest reading, and the pure rows drown the
  others: a reviewer reads twelve lines about `fmt` and `cmp` to find the one about `time`. The mission still
  writes a row for everything that reaches outside.
- **A list of whole modules only.** `Duration` and `Arc<dyn Port>` are in most cores. Refusing them brings back a
  row for all of `time` or all of `sync`, which allows the clock and the locks with them: less strict, not more.
- **The same list for Node.js built-ins (`path`, `url`, `util`), or none for Rust, for symmetry.** The two cases
  differ. JavaScript has its maps, text and numbers without an import, so a core needs few built-ins; Rust
  has them in `std`. And the modules one would list for Node.js are mixed: `path.resolve` reads the working
  directory. The asymmetry has a cost, a TypeScript core that joins paths writes a row, and it is what `/1`
  refuses today: changing it would be another policy, with its own reasons.
- **Disclose the standard library instead of judging it.** Then `std::thread::spawn` in the core would pass
  unread when written in full.

## What would settle it

- Done on 2026-12-28: the maintainer accepted decision 4's two tables; the doubtful lines were `Arc`,
  `future`, `any`, `collections` (random order), `hint`, `SocketAddr`, and `println!` refused when written bare.
- `test/unit/analysis-policy.test.js`: `/1` has the table of `v0.47.0` and its findings on the 475 recorded trees, and a
  tree with `.rs` files gives
  0.47.0's reading under `/1` and is judged under `/2`.
- `test/unit/analyze-rust.test.js`: a core that uses the listed library is green in both spellings, a module
  left out is red in both; a crate path in full is judged like its `use`; each defect the two reviews of 2026-12-28
  found is red or disclosed, and the valid form beside it green; valid Rust has no finding; a Rust
  mission reaches `re-derived` under `/2` and falls back to `mechanical` under `/1`.
- `test/unit/analyze-gate.test.js`: `init` pins `/2`, and `update` leaves a `/1` pin alone.

**Against**: a listed module shown to reach outside the process by a path the reading sees, or a finding under
`/2` on Rust that compiles and stays in its core.

## Reevaluation trigger (mandatory, dated)

Reopen when a listed module gains an item that reaches outside the process (as `std::hash` did with
`RandomState`), when two missions write the same row for a module left out, at the first false red on a Rust
core, when a Node.js list is asked for, or on 2027-03-28, whichever comes first. Once `/2` is released, any
change to the list, or to the findings of the reading, is `runward-analysis/3`.

**Trigger set on**: 2026-12-28 · **Watched via**: `test/unit/analysis-policy.test.js` and
`test/unit/analyze-rust.test.js` on every pull request, and the `undue-refusal` entries of
`docs/compliance/known-defects.md`.
