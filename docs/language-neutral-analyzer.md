# A language-neutral analyzer: one plugin per language, Rust first

This note develops the decision recorded in
[ADR-0133](adr/ADR-0133-language-neutral-analyzer-interface-rust-first.md). The ADR is the source of the
decision; this note explains the mechanism it decides on. Nothing here changes the decision, and where the
two disagree, the ADR wins.

## Why the built-in analyzer has to stop assuming two languages

Before ADR-0133, the analyzer (`runward-analysis/1`, read by `src/lib/analyze.ts`) routes every delivered file by its
extension into three buckets: `analysedExtensions` (JavaScript and TypeScript), `configExtensions`
(JSON, YAML, TOML and friends, read for secrets), and `otherLanguages` (a fixed map from extension to a
name, `.rs` to `Rust` among them). Everything in the third bucket is disclosed in `reading.notAnalyzed` and
never judged. The consequence is exact and measured: `re-derived` requires that "no applied row rests on a
declaration, and the declared territory is analysed" (ADR-0119 decision 2). A Rust core is never analysed,
so the mission cannot reach `re-derived`, and ADR-0119 decision 4 lowers it to `mechanical` with the line
"re-derived: not reachable, Rust is not analysed; this run requires mechanical".

The fix is not to teach `analyze.ts` about Rust. It is to give the analyzer a language-neutral seam so that
a language is a plugin, and the family logic (linkage, boundary, test integrity) reads facts instead of
reading JavaScript and TypeScript text directly.

## The interface

A language plugin is a deterministic, offline reading of source text at rest. It runs nothing and calls no
model, the same contract `ANALYSIS_NON_SCOPE` already states. For the language it owns, it declares:

1. **The files it reads.** The extensions it owns, and which of them are configuration rather than source.
   `walkScope` routes by this declaration, so the expected set of a run Statement (ADR-0120 decision 4)
   remains derived from the tree and never chosen by the run's writer.

2. **The exported symbols of each file.** For each file, a set of names it exports. This is what lets the
   linkage family re-derive `import-not-exported` and `type-import-not-exported` in the new language: an
   import of a name the target does not export is a finding, exactly as it is today for JavaScript.

3. **The imports each file makes.** For each import statement, the module specifier, the target file it
   resolves to, and the imported names. This is what lets the boundary family judge what a module reaches:
   a `domain-core` module that imports `network`, `process` or `code-execution` capability, or imports
   outside the core, is refused. The boundary is not "checked" by the language plugin itself; the plugin
   supplies the imports, and the existing family judges them.

4. **The tests it recognizes.** Which files are tests, and the names of the test cases. This is what lets
   the test-integrity family apply to the language's tests instead of silently skipping them.

5. **The files it actually read, and what it still leaves unread.** A plugin is allowed to be narrower than
   the language on day one. Anything it does not read must be named, so `notAnalyzed` stays honest: a Rust
   plugin that does not yet settle `cfg` feature-gated items or workspaces says so, and those files are
   disclosed rather than silently treated as read.

The JavaScript/TypeScript reading already in `analyze.ts` becomes the reference implementation behind the
same interface. This is the load-bearing part of the sequencing: the seam is written against two languages
from the first change, so it cannot come out Rust-shaped.

## What a plugin is not

A plugin does not run a test runner, does not produce a report, and does not grade an execution. Those stay
the job of the tool adapters (`src/lib/tool-adapters.ts`, ADR-0056), which read a committed artifact by
structural marker. The split is the same one ADR-0119 draws between static and execution evidence: a plugin
supplies the static facts (`re-derived`), a tool adapter supplies the report (`attested`). The mutation fact
is a third thing, `MUTATOR_LANGUAGES` in `src/lib/mutation-targets.ts`, and it stays JavaScript and
TypeScript until `runward-run` has a Rust mutator; a Rust row then reaches `attested` for its static half
without the mutation fact, and says so, exactly as ADR-0119 decision 2 already spells out per language.

## How `scope.other` and `notAnalyzed` change

Today every non-JS/TS language lands in `scope.other: Map<string, string[]>`, and two disclosures name it:
`"${language} source (the policy reads …)"`, with the languages the pinned policy reads, and `"domain-core files in a language
the policy does not read: their boundary is not checked"` (the disclosures at the end of `analyzeDelivery`).

With the seam:

- A language a plugin covers leaves `scope.other` and joins the analysed set, read by its plugin. Its files
  count in `files.analysed`, its exports and imports feed the families, and its tests are judged.
- A language no plugin covers stays in `scope.other` exactly as today: counted, disclosed, and the fallback
  to `mechanical` applies under a lock that asks for `re-derived`.
- The two `notAnalyzed` entries do not disappear. They shrink by one language and their wording stops being
  the whole story: they name every language the policy does not read, and every `domain-core` file in a
  language no plugin reads. The `languageFallbackLine` in `src/lib/evidence-levels.ts` keeps its job for the
  languages that remain unread, and learns a language is covered from the plugin's declaration, not from a
  second list maintained by hand.

The expected set (`analysisScope`) and the fallback both derive "which languages are unread" from the same
single source: the plugins the pinned policy names. A language is unread when none of them owns it.

## Which policy reads Rust

A released policy is never edited (ADR-0118 decision 3), neither its table nor what its reading refuses, so the
Rust reading has its own
([ADR-0134](adr/ADR-0134-a-released-analysis-policy-is-restored-rust-is-read-under-a-new-one-with-a-list-of-the-standard-library-the-core-may-use.md)):

| Pin in `runward/scaffold-lock.json` | Reads |
|---|---|
| `runward-analysis/1` (0.47.0) | JavaScript and TypeScript. `.rs` files are listed as not analysed |
| `runward-analysis/2` (0.48.0, what `runward init` pins) | the same, and Rust |

An upgrade of runward never changes the pin. To have an existing mission's Rust read, change the line.

Under `runward-analysis/2`, a Rust `domain-core` may use these parts of the standard library with no row in
`runward/analysis.md`: values, text and numbers (`std::option`, `std::string`, `std::num`…), traits
(`std::fmt`, `std::cmp`, `std::iter`, `std::error`…), memory the process holds (`std::collections`, `std::rc`,
`std::cell`…), and six single items, `std::time::Duration`, `std::sync::Arc`, `std::sync::Weak`,
`std::net::IpAddr`, `std::net::Ipv4Addr` and `std::net::Ipv6Addr`. Anything else (`std::io`, `std::thread`,
`std::path`, the rest of `std::time` and `std::sync`, `println!`, `env!`…) needs a row:

```markdown
## Allowed imports in the domain core

| Module | Why |
|---|---|
| `std::sync` | a lock around the in-memory index; the core starts no thread |
| `std::path::PathBuf` | the core names files and never opens them |
```

A row that names a module covers the module, and a row that names an item covers that item only: with the second
row above, `std::path::Path` is still refused. A row covers the `use`, the path written in full, and the `core::`
and `alloc::` spellings. The full list, and the reason for each module left out, are in ADR-0134 decision 4.

A Rust file is a test when it is declared under `#[cfg(test)]`, or when it is in the `tests/` directory beside a
`Cargo.toml`. Code under `#[cfg(any(test, feature = "…"))]` is judged, since a feature can bring it into a build.
A file nested or tangled past any code a person or a generator writes is listed as not read; the others are judged.
What the reading leaves open is listed in ADR-0134 decision 6, and named in the report.

## The re-derivation path, per language

`re-derived` is a property of the static pieces ADR-0119 lists: "a pointer that resolves, a symbol present,
an ADR that resolves". A plugin extends those pieces to a new language without inventing new ones:

- a cited file pointer resolves the same way it always did, whatever the language;
- a cited symbol present in a `.rs` file is re-derived from the plugin's exported-symbol set, the way
  ADR-0114 reads a symbol present outside comments in JavaScript;
- an import that resolves to an exported name is re-derived from the plugin's imports and exports, the way
  the linkage family already checks `import-not-exported`;
- a test named by a row is re-derived from the plugin's test recognition.

None of this changes what `re-derived` means. It changes which languages can produce the facts the level
already demands. A Rust mission then meets `re-derived` under its lock and under `--require re-derived`,
with `runward check --strict` analysing its `.rs` sources and re-deriving the evidence attachments, which is
the acceptance criterion.

## Sequencing: Rust first, and why it is a seam, not a special case

Rust is first because the issue is a Rust mission and Rust is the smallest complete proof: one language, a
module and import model, a test convention. The risk to close is that the first non-JavaScript plugin comes
out as a Rust-shaped special case that the next language cannot use. The interface is therefore defined
against two implementations in the same change: the existing JavaScript/TypeScript reading becomes the
reference implementation, and the Rust plugin is the first new one. A second non-JavaScript language later
lands as a further plugin, one change, without touching the family logic in `analyze.ts`.

## What this does not cover

- **Execution evidence.** Test results, coverage, mutation: tool adapters and `runward-run`, unchanged.
- **Every other language.** Go, Python, Java and the rest stay in `scope.other` and at `mechanical` until
  each gets a plugin. The non-goal of the issue is explicit: nothing is blocking, non-JS/TS missions stay
  in `mechanical` until delivered.
- **Rust's full model on day one.** `cfg` feature-gated items, procedural macros, workspaces: whatever the
  first Rust plugin does not settle stays disclosed in `notAnalyzed`, never silently read.
- **The parser choice.** Whether the Rust plugin parses with a hand-written reader or a dependency is
  pinned in the change that implements the ADR, and it must keep the reading deterministic, offline and
  dependency-light. This note does not choose it.
