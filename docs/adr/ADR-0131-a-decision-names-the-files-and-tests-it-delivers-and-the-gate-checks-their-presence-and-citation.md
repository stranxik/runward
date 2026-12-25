# ADR-0131: A decision names the files and tests it delivers, and the gate checks their presence and citation

**Date**: 2026-12-25
**Status**: proposed. It records a gap the maintainer surfaced on 2026-12-25, relayed by the Dropyour
session: a decision promising a repair (« Se connecter ») read green while the repair's files and tests were
absent from the delivery. The maintainer has not read this text: it becomes accepted with his approval of
the pull request that carries it, or is amended on his review. Non-constitutional: it adds one optional
field to a decision record and one gap family to the gate, changes no existing format, and amends no
accepted record
**Deciders**: the maintainer, by approving the pull request that carries this record; proposed by an agent
session. Under ADR-0088 decision 4 the maintainer is the single accountable person, and the agent's writing
is disclosed throughput, not independent review
**Method**: read on a clone at `main@a2cb18c`: `src/lib/conformance.ts` (`adrDecision`, `adrStatusWord`,
`declaredUncarriableNatures`, the `**Nature not carried**` reader), `src/lib/evidence.ts`
(`parseEvidencePointers`, `resolveEvidencePath`), `src/lib/attestation.ts` (`missionStateFiles`,
`deliveredTreeOf`), `src/lib/delivered-tree.ts`, ADR-0113, ADR-0115, ADR-0117, ADR-0120. The
`**Nature not carried**` reader is the precedent: one bold label in the decision's body, read by the same
machine that reads `**Status**`, no registry beside the journal.
**Relates to**: [ADR-0117](ADR-0117-the-verdict-measures-what-the-accountable-people-declared-against-what-the-agent-delivered-decisions-code-and-execution-each-at-a-named-level.md)
(the declared-vs-delivered gap, measured by proof level), [ADR-0113](ADR-0113-verify-says-verified-only-for-what-it-re-derives-names-what-it-covers-and-sends-an-attestation-back-to-the-runward-that-produced-it.md)
(the delivered tree), [ADR-0120](ADR-0120-an-executor-outside-the-cli-runward-run-executes-the-tests-in-a-pinned-container-and-the-operators-ci-signs-what-it-wrote.md)
(the tested code), [ADR-0115](ADR-0115-the-shipped-example-cites-machine-evidence-the-ci-regenerates-it-before-the-gate-and-a-required-nature-refuses-under-strict.md)
(the required evidence nature)

## Context

The gate judges the current tree against static expectations — the document templates, the rules, the cited
evidence. It never judges what a decision promised. A decision that says « repair Se connecter » creates no
machine-readable expectation, so the gate stays green when the repair's files and tests are absent from the
delivery.

ADR-0117 already measures the declared-vs-delivered gap, but through the *level* of proof (declared,
re-derived, attested), not through files and tests a decision names. What comes close, without covering it:

- `--whole-tree` + `verify` (ADR-0113) names a file removed since a previous attestation, but does not know a
  file was *expected*;
- the mutation leg (ADR-0120 R2) checks that a cited test exercises the cited code, only when code and test
  are already cited;
- `requiresUnmet` (ADR-0115) checks the evidence *nature* a rule requires, not the presence of a promised
  file.

## Decision

A decision may carry one more bold label in its body, read the way `**Status**` and `**Nature not carried**`
are read — through the same journal and the same reader (`adrDecision`), never a registry beside it:

`**Delivers**:` a comma-separated list in the existing pointer grammar (`file:` and `test:`).

For each decision that carries the label, the gate checks, on a strict run:

1. **presence** — every pointer resolves to an existing file; a pointer that does not resolve is a
   conformance gap (`deliverable-missing`), refused, exit 1;
2. **citation** — every `test:` name appears on at least one applied row, so it counts in the verdict and is
   not merely a file on disk.

The label is opt-in: a decision without it changes nothing, and a run with no such decision keeps its bytes.
Judging whether a cited test *fails when the promised code changes* stays outside the gate — that is
`runward-run`'s mutation leg (ADR-0120 R2), which already answers it when the row cites code and test.

## Consequences

- The gate gains one opt-in count and one new gap family, disclosed and counted like the others; no existing
  payload changes shape.
- A decision that promises files it does not deliver is now refused instead of reading green.
- The reading stays within ADR-0054: files are read and pointers resolved, nothing is executed.

## Alternatives discarded

- A YAML front-matter block: the decision corpus has none; adding one would fork the reader.
- A registry beside the journal: the `**Nature not carried**` comment already rejects it — a second list drifts.
- Presence alone, without citation: a test file on disk that no row cites would read as delivered without ever
  reaching the verdict.

## What would settle it

- A first real mission whose decision names a file or test it delivers: the gate refuses while it is missing
  and goes green once it is present, without a false red.
- A deliverable the `file:` / `test:` pointer grammar cannot express (a glob, a directory, a generated set):
  then the grammar is widened, or a narrower field replaces the label.
- A promised file that legitimately lives outside the project root: then presence resolves against a base the
  declaration names, or the label stays limited to project-relative paths.
- A decision that delivers a file no rule cites: then presence alone is enough and the citation check is
  limited to `test:` (which the gate reads), or dropped.

## Reevaluation trigger (mandatory, dated)

Reopen if any of:
- a decision names a file or test the gate cannot resolve and the cause is a gap in the grammar rather than a
  genuinely missing file;
- `runward-run`'s mutation leg grows to cover a declared deliverable end to end, at which point
  presence-and-citation may be subsumed by execution.

**Trigger set on**: 2026-12-25 · **Watched via**: a reported false red or a deliverable the pointer grammar
cannot name, plus the `test/unit` corpus that pins the `**Delivers**` reading.
