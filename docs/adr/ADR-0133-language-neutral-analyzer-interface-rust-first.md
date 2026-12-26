# ADR-0133: the analyzer grows a language-neutral interface with one plugin per language, and Rust ships first

**Date**: 2026-12-26
**Status**: proposed. The maintainer has not read this text: it becomes accepted with his approval of the
pull request that carries it, or is amended on his review. Non-constitutional: it adds a seam inside the
built-in analyzers, touches no accepted record and does not touch the zero-network, zero-LLM gate (ADR-0001).
**Deciders**: Thibault Souris (maintainer), by approving the pull request that carries this record; proposed
by an agent session. Under ADR-0088 decision 4 the maintainer is the single accountable person, and the
agent's writing is disclosed throughput, not independent review.
**Method**: read on a clone at `main@4b80bfcdae7e76be17f9127c6395b047a47b9d38`: `src/lib/analyze.ts`
(`AnalysisReading.notAnalyzed`, `walkScope`, the `scope.other` disclosures, `analysisScope`),
`src/lib/evidence-levels.ts` (the four levels, `languageFallbackLine`, `levelRequiredOf`),
`src/lib/verdict.ts` (ADR-0119 decision 4, the effective level), `src/lib/tool-adapters.ts`,
`src/lib/tools.ts`, `src/lib/mutation-targets.ts` (`MUTATOR_LANGUAGES`), `src/lib/analysis-policy.ts`
(`runward-analysis/1`, `otherLanguages`), `src/lib/characterize.ts` (the Rust signals), ADR-0119, ADR-0131,
ADR-0132.
**Relates to**: [ADR-0119](ADR-0119-three-levels-of-proof-and-one-required-level-each-row-says-whether-its-evidence-is-re-derived-attested-or-declared.md)
(the levels of proof and the language fallback this removes for one language),
[ADR-0118](ADR-0118-built-in-analyzers-read-the-delivered-code-against-what-the-mission-declares-under-a-policy-it-pins.md)
(the built-in analyzers whose reading this extends),
[ADR-0120](ADR-0120-an-executor-outside-the-cli-runward-run-executes-the-tests-in-a-pinned-container-and-the-operators-ci-signs-what-it-wrote.md)
(the per-language mutator precedent), [ADR-0131](ADR-0131-a-decision-names-the-files-and-tests-it-delivers-and-the-gate-checks-their-presence-and-citation.md)
(the last proposed record and its form), issue #539.

## Context

The built-in analyzers (`runward-analysis/1`) read JavaScript and TypeScript only. `walkScope` in
`src/lib/analyze.ts` routes every delivered file by extension: the policy's `analysedExtensions` into
`scope.analysed`, its `configExtensions` into `scope.config`, and its `otherLanguages` (a fixed map from
extension to a language name, including `.rs` as `Rust`) into `scope.other`. A file whose extension is in
none of the three is not read at all.

Two disclosures then say what was not read. `reading.notAnalyzed` (line 68 of `analyze.ts`) carries, per
language in `scope.other`, `what: "${language} source (the policy reads JavaScript and TypeScript)"`, and a
second entry, `coreOther`, names the `scope.other` files the territory map binds to `domain-core` with
`what: "domain-core files in a language the policy does not read: their boundary is not checked"` (lines
2656-2661). `characterize` detects Rust by `Cargo.toml`/`Cargo.lock` for the inventory only (ADR-0037);
that signal never reaches the analysis.

The cost is paid at the level of proof. `re-derived` (ADR-0119 decision 2, `src/lib/evidence-levels.ts`)
requires that "no applied row rests on a declaration, and the declared territory is analysed". A mission
whose core is Rust has its territory unread, so it cannot meet `re-derived`: under a lock that asks for it,
ADR-0119 decision 4 (`src/lib/verdict.ts`, `languageFallbackLine`) lowers the run to `mechanical` and prints
"re-derived: not reachable, Rust is not analysed; this run requires mechanical"; under
`--require re-derived` the run exits 5. The honest mission is capped at `mechanical` for no reason but the
language.

Two existing shapes already do this kind of work per language, and the decision imitates both without
duplicating either. The tool adapters (`src/lib/tool-adapters.ts`, ADR-0056) read a committed artifact by
structural marker, deterministically, offline, never running the tool. `MUTATOR_LANGUAGES`
(`src/lib/mutation-targets.ts`) already names a capability per language (JavaScript and TypeScript today,
held equal to `runward-run`'s own list). What neither provides is a reading of source text in a language
other than JavaScript and TypeScript.

## Decision

The built-in analyzer grows a language-neutral interface with one plugin per language, and a Rust plugin
ships first. Not a Rust special case: a seam that any language can sit behind, with Rust as its first
non-JavaScript inhabitant.

1. **The interface.** `analyze.ts` stops hard-coding the JavaScript and TypeScript families against the
   file text. Its family logic (linkage, boundary, test integrity, secrets in configuration text) reads the
   *facts* a language plugin produces for the files the plugin declares it reads. The JavaScript/TypeScript
   reading already in the file becomes the reference implementation behind the same interface, so the seam
   is written against two languages from the first change and cannot be Rust-shaped.

2. **The plugin contract.** A language plugin declares, for the language it owns:
   - **the files it reads** (the extensions it owns, and which of them are configuration rather than
     source), so `walkScope` can route them and the expected set of a run Statement (ADR-0120 decision 4)
     stays derived, never chosen;
   - **the exported symbols of each file it reads** (a name, and whether it is exported), so the linkage
     family can re-derive `import-not-exported` and `type-import-not-exported`;
   - **the imports each file makes** (module specifier, the target it resolves to, the imported names), so
     the boundary family can judge what a module reaches and refuse a `domain-core` capability
     (`network`, `process`, `code-execution`) or an import outside the core;
   - **the test files and test names it recognizes**, so the test-integrity family applies to the
     language's tests;
   - **the list of files it actually read**, and the languages it still leaves unread, so `notAnalyzed`
     and the language fallback stay honest per language.

   A plugin runs nothing and calls no model: it is a deterministic, offline reading of source text at rest,
   exactly the contract the analyzers already state in `ANALYSIS_NON_SCOPE` and ADR-0054.

3. **What changes in `scope.other` and `notAnalyzed`.** A language a plugin covers leaves `scope.other` and
   joins the analysed set, under its own plugin. A language with no plugin stays exactly where it is today:
   counted under `notAnalyzed`, disclosed, and the fallback to `mechanical` applies. The two `notAnalyzed`
   entries shrink by one language, they do not disappear: the entry still names every language the policy
   does not read, and the `domain-core` boundary entry still names core files in a language no plugin reads.

4. **The re-derivation path per language.** A plugin's facts feed the same families, so the static pieces
   ADR-0119 lists are re-derived in the new language by the same checks: a pointer that resolves, a symbol
   present, an import that resolves to an exported name, a test named. The execution pieces (`attested`)
   are unchanged: a test runner report is read by a tool adapter, never re-derived by a language plugin, and
   a Rust row reaches `attested` for its static half once the territory is read, with the mutation fact
   absent until `runward-run` has a Rust mutator (ADR-0119 decision 2 already says so per language).

5. **Sequencing.** Rust first because the issue is a Rust mission and it is the smallest complete proof:
   one language, its module and import model, its test convention. The interface is defined against the
   JavaScript/TypeScript reference and the Rust plugin together, so the seam is language-neutral before a
   second non-JavaScript language exists. Further languages land as further plugins, one change each,
   without touching the family logic.

6. **Acceptance criteria** (kept as the issue states them): a Rust mission reaches `re-derived`;
   `runward check --strict` analyses the `.rs` sources and re-derives the evidence attachments. Non-goal:
   nothing is blocking, non-JS/TS missions stay in `mechanical` until this is delivered.

## Consequences

- **Positive.** A Rust mission whose core is Rust can reach `re-derived` under its lock and under
  `--require re-derived`, instead of being capped at `mechanical` by its language. The seam is reusable: the
  next language does not re-open the analyzer's family logic. The expected set and the language fallback
  learn a language is covered from one place, not from a list maintained by hand.
- **Negative, accepted.** One more interface in the verdict path, and a second implementation (Rust) to keep
  honest against the reference; the first Rust reading will be narrower than the JavaScript one (Rust's
  module model, `cfg` feature-gated items and workspaces are not all settled on day one), and any gap must
  stay disclosed in `notAnalyzed` rather than silently read. The exact parser a plugin uses (hand-written,
  tree-sitter, another tool) is pinned in the change that implements it, and is a new thing to keep
  deterministic and dependency-light.
- **On other boundaries.** No crossing of ADR-0054: every plugin reads files at rest. The language fallback
  of ADR-0119 decision 4 is not removed; it is met for one more language. Tool adapters are untouched: a
  report stays a committed artifact, not source text.

## Alternatives discarded

- **A Rust special case, a second reader beside `analyze.ts`.** Rejected: it forks the reading, and the
  next language would ask for a third; the issue is the seam, not Rust.
- **A general-purpose parser (tree-sitter) as a dependency of the verdict path.** Rejected for now: parsing
  complexity and a dependency enter the deterministic offline reading; the interface keeps the reading as
  pure facts, and the parser behind the Rust plugin stays an implementation detail pinned in the change.
- **Keep the fallback and accept `mechanical` for every non-JS/TS mission.** Rejected: the issue is that a
  Rust core is a real mission shape, and the level exists to name that gap honestly, not to be accepted
  forever.
- **Loosen `re-derived` so an unanalysed territory still meets it.** Rejected: ADR-0119 decision 2 is the
  point of the level; weakening it would overstate what runward recomputes.
- **One standalone function per language, like the tool adapters, with no shared seam.** Rejected: tool
  adapters read committed reports, not source text, so their shape (detect, then read one recorded result)
  does not carry symbols, imports and tests; a shared interface is what lets `notAnalyzed`, the expected set
  and the fallback learn a language is covered in one place.

## What would settle it

- A Rust fixture mission whose `domain-core` is Rust reaches `re-derived` under its lock and under
  `--require re-derived`, with `runward check --strict` re-deriving an import linkage and a cited symbol in
  a `.rs` file, and exits 0.
- A planted mismatch (a `.rs` file importing a name its target does not export, or a core module importing
  a capability outside the boundary) reddens, proving the Rust plugin's facts feed the linkage and boundary
  families and not a presence check.
- A non-JS/TS language with no plugin still reads the fallback line and meets `mechanical`, unchanged.
- The interface is written against two implementations (the JavaScript/TypeScript reference and Rust), so a
  third language can be added without touching `analyze.ts`'s family logic.

**Against**: the interface as drawn cannot express a fact the second language needs, which is the
re-evaluation trigger above rather than a widening done silently in the change.

## Reevaluation trigger (mandatory, dated)

Reopen when a second non-JavaScript language plugin is proposed and the interface cannot express its facts
without widening; when Rust's model diverges from the contract (macros, `cfg` feature-gated items,
workspaces) and a fact the families need cannot be produced; or when a plugin's parser grows a dependency or
a runtime behaviour that threatens the deterministic, offline reading (ADR-0054).

**Trigger set on**: 2026-12-26 · **Watched via**: the Rust fixture in the analyzer's test corpus, the
`--require re-derived` golden on that fixture, and the language fallback tests in
`test/unit/levels-lock.test.js`.
