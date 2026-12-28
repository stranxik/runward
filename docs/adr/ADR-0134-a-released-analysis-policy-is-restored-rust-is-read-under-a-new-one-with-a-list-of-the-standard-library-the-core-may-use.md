# ADR-0134: a released analysis policy is restored, Rust is read under a new one, with a list of the standard library the core may use

**Date**: 2026-12-28
**Status**: proposed. It repairs a breach of ADR-0118 decision 3 that no release carries, and adds
`runward-analysis/2`. Non-constitutional: it edits no accepted record and does not touch the zero-network,
zero-LLM gate (ADR-0001).
**Deciders**: the maintainer, who has not ratified this text. On 2026-12-28 they agreed on principle to a list
of standard library modules a Rust core may use with no allowance row, asking that it fit the architecture;
the list itself is this record's proposal. Written by an agent session: under ADR-0088 decision 4 the
maintainer is the single accountable person, and the agent's writing is disclosed throughput, not independent
review.
**Method**: the build of the tag `v0.47.0` and the build of this tree, run on the same trees and compared
(below); the reading run on the 118 published crates of a local cargo registry, which compile, so a broken
link reported in one is false. Read: `src/lib/analysis-policy.ts`, `analyze.ts`, `language-plugin.ts`,
`rust-reader.ts`, `evidence-levels.ts`, `src/commands/init.ts`, `update.ts`.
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

3. **A machine holds the rule.** `test/unit/analysis-policy.test.js` keeps the digest of each released policy.
   An edit reddens it, and so does a release whose changelog names a policy without a digest.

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
   | Single items | `time::Duration`, `sync::Arc`, `sync::Weak` |
   | Macros | those that build or check a value or name the source: `format` `write` `matches` `assert` `panic!` `todo` and their kin |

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
   | `net`, `process`, `env`, `fs` | the network, processes and the environment stay capabilities; the disk stays refused. `core::net` holds addresses only, and is refused as a module, not as the network |
   | `print!`, `println!`, `eprintln!`, `dbg!`, `env!`, `include_str!` as `std::` paths | output, and reads of the build's environment and files |

   Known and accepted: `HashMap::new()` seeds its keys at random, so its order of iteration differs from one
   run to the next. `collections` stays in the list, since refusing the language's map would empty the list of
   its purpose; a core that needs a stable order takes `BTreeMap`.

5. **One answer per path, however it is written.** `use std::x`, `std::x::Y` in full, `use std::x;` then
   `x::Y`, and the `core::` and `alloc::` spellings are one module: allowed, or refused as `core-import-builtin`.
   One allowance row covers them all. No standard library path is disclosed in one form and refused in the other.

6. **`crate::`, `super::` and `self::` paths are judged in full like their `use`.** One walk serves both: down
   to the deepest delivered file, the rest naming an item of it. A path into a file outside the core is
   `boundary/core-import-outside`. When the walk does not settle (a module placed by `#[path]` or not delivered,
   a macro's arguments, an item a macro makes), the path is disclosed, imported or not, never judged. Whether
   the named item exists is still asked of a `use` only.

7. **A new mission and the example pin `/2`** (ADR-0118 decision 4). An existing mission keeps its pin;
   `update` never changes it. A mission on `/1` moves by editing the line in `runward/scaffold-lock.json`.
   runward's own lock pins no analysis policy, and this record does not change that.

## Consequences

- **Measured, `/1`**: of the 2,546 trees, 2,545 read identically under 0.47.0 and this tree. The other pins an
  id neither ships, and its message now lists two policies.
- **Measured, `/2`**: on the 118 crates, the 3,122 false findings of the `use` reading fall to zero. With one
  directory of each crate declared as the core, the reading reports 1,503 imports outside it, each naming a
  delivered file that declares the name; a sample of them was read by eye.
- **Accepted: a crate path that does not resolve is disclosed, no longer refused.** `use crate::gone::x` was a
  finding. The reading cannot tell it from a module placed by `#[path]`, and code that names a missing module
  does not compile.
- **Accepted: two policies to keep.** `/1` stays shipped as long as a mission can pin it.
- **What the list does not see.** A method reaches outside with no path (`path.exists()` on a value handed to
  the core), and `println!` written bare is not a path. Neither is judged, before or after this record.
- **What the reading can still get wrong.** A type generated by a derive (`ConfigBuilder`) and imported by name
  reads as not exported: no crate of the 118 shows it, and it is a possible false red.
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

- The maintainer reads decision 4's two tables and accepts or strikes each line; the doubtful ones are `Arc`,
  `future`, `any`, `collections` (random order) and `hint`.
- `test/unit/analysis-policy.test.js`: `/1` has the digest of `v0.47.0`, and a tree with `.rs` files gives
  0.47.0's reading under `/1` and is judged under `/2`.
- `test/unit/analyze-rust.test.js`: a core that uses the listed library is green in both spellings, a module
  left out is red in both; a crate path in full is judged like its `use`; valid Rust has no finding; a Rust
  mission reaches `re-derived` under `/2` and falls back to `mechanical` under `/1`.
- `test/unit/analyze-gate.test.js`: `init` pins `/2`, and `update` leaves a `/1` pin alone.

**Against**: a listed module shown to reach outside the process by a path the reading sees, or a finding under
`/2` on Rust that compiles and stays in its core.

## Reevaluation trigger (mandatory, dated)

Reopen when a listed module gains an item that reaches outside the process (as `std::hash` did with
`RandomState`), when two missions write the same row for a module left out, at the first false red on a Rust
core, when a Node.js list is asked for, or on 2027-03-28, whichever comes first. Once `/2` is released, any
change to the list is `runward-analysis/3`.

**Trigger set on**: 2026-12-28 · **Watched via**: `test/unit/analysis-policy.test.js` and
`test/unit/analyze-rust.test.js` on every pull request, and the `undue-refusal` entries of
`docs/compliance/known-defects.md`.
