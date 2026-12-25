# ADR-0132: the dated-facts watch also tracks the OWASP Agentic Top 10

**Date**: 2026-12-26
**Status**: proposed. It closes a gap the maintainer surfaced on 2026-12-25 (« il faudrait que ça soit surveillé aussi non ? »): ADR-0009 makes the OWASP Top 10 for Agentic Applications (ASI01–10) the gate's risk grammar and records it as « watched », but ADR-0032's `watch-external-facts.yml` covers only OSCAL and the regime dates, so a revised taxonomy would silently stale the 64 rules' `asi:` mapping. The maintainer has not read this text: it becomes accepted with his approval of the pull request that carries it, or is amended on his review. Non-constitutional: it extends the coverage of an existing non-blocking scheduled workflow and does not touch the zero-network, zero-LLM gate (ADR-0001).
**Deciders**: the maintainer, by approving the pull request that carries this record; proposed by an agent session. Under ADR-0088 decision 4 the maintainer is the single accountable person, and the agent's writing is disclosed throughput, not independent review.
**Method**: read on a clone at `main@0a21991`: `docs/adr/ADR-0032-track-current-oscal-and-watch-dated-external-facts.md`, `docs/adr/ADR-0009-owasp-agentic-top-10-as-the-gate-risk-grammar.md`, `.github/workflows/watch-external-facts.yml`, `src/lib/compliance.ts` (`ASI_CATALOG`), `docs/spec/runward-oscal-mapping.md`. The source `https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/` was fetched (HTTP 200, title « OWASP Top 10 for Agentic Applications for 2026 »); its `/resource/` index returns 404, so no machine-readable edition index exists today.
**Relates to**: [ADR-0032](ADR-0032-track-current-oscal-and-watch-dated-external-facts.md) (the dated-facts watch this extends), [ADR-0009](ADR-0009-owasp-agentic-top-10-as-the-gate-risk-grammar.md) (the risk grammar whose revision this watch surfaces), [ADR-0001](ADR-0001-enforce-declared-rule-conformance-at-the-gate.md) (the zero-network gate the watch stays outside).

## Context

ADR-0032 built a scheduled, non-blocking workflow that watches dated external facts out-of-band and opens a tracking issue on drift, so a pinned value can never fall behind the world unnoticed. It covers two families: the OSCAL schema version (compared against NIST's latest release) and the dated regulatory facts (`regimes/*.json` `reviewBy` dates and source drift).

ADR-0009 made the OWASP Top 10 for Agentic Applications (ASI01–10) the gate's risk grammar: the 64 craft rules map to it through `asi:` / `noAsi:` frontmatter, so the conformance manifest reads as ASI coverage. Its "Reevaluation trigger" says to reopen « when OWASP publishes a revised Agentic Top 10 (category renames/renumbering) » and records « Watched via: OWASP Agentic Top 10 releases ». That "Watched via" is prose, not a watch: nothing fetches the OWASP source, and the workflow ADR-0032 built does not mention OWASP.

The pin exists but is inert. `src/lib/compliance.ts` pins `ASI_CATALOG = "https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/"`. The URL encodes the edition (`for-2026`), but nothing checks whether OWASP has published a newer edition or renamed a category. The internal guard (`rules.test.js` refuses a CRITICAL/HIGH rule carrying neither `asi:` nor `noAsi:`) proves the mapping is *complete* — repo against doc — not that the taxonomy is still *current* — repo against world. A revised taxonomy (a category renamed, or renumbered) would silently change what the 64 rules' `asi:` fields mean, with no test reddening and no issue opening. That is the exact silent staleness ADR-0032 exists to end, in the one external fact it does not yet watch.

## Decision

The dated-facts watch gains a third family: the OWASP Agentic Top 10.

1. **Track the OWASP Agentic Top 10 edition as a dated external fact**, alongside OSCAL and the regime dates, in `.github/workflows/watch-external-facts.yml`.
2. **Detect a revised edition.** The watch checks the pinned source (`ASI_CATALOG`) for a newer `for-YYYY` edition, and/or a change in the ASI category list (names, count, or ordering), using the existing source-drift pattern (the workflow's section 3). Because OWASP exposes no machine-readable edition index (its `/resource/` index 404s), the precise probe — which URL to fetch and which pattern marks a new edition — is pinned in the change that implements this record, and is named in the finding.
3. **Surface, never bump.** On drift the watch opens or refreshes the same tracking issue, with a finding that names the response: re-map the `asi:` fields of the 64 rules and re-pin `ASI_CATALOG` — the response ADR-0009 already declares. Re-mapping stays a deliberate, ADR-traced human decision, never automatic, exactly as the OSCAL bump does.
4. **Stay outside the gate.** Non-blocking, scheduled, with network, never fails a build — the zero-network, zero-LLM invariant (ADR-0001) is untouched.

## Consequences

- **Positive.** ADR-0009's declared « Watched via: OWASP releases » becomes a real watch; a revised taxonomy surfaces as a triageable issue instead of silently staling the 64 rules' `asi:` mapping.
- **Negative, accepted.** OWASP's source is a web page, not a versioned release like NIST OSCAL, so the drift probe is an edition/content probe rather than a version comparison, and may need tuning (its first correctness is an open item, below).

## Alternatives discarded

- **Rely on ADR-0009's prose « Watched via ».** Rejected: it is the silent staleness this record ends — no one reads a « Watched via » line on a schedule.
- **A gate test that reddens when OWASP revises.** Rejected: wall-clock and network in the deterministic, zero-network critical path (ADR-0001), the same reason ADR-0032 kept the watch out-of-band.
- **Auto-bump the `asi:` mapping.** Rejected: re-mapping a risk taxonomy is a judgement, never a script, mirroring the OSCAL bump's « deliberate, ADR-traced » rule.

## What would settle it

- The precise probe: whether the OWASP Gen AI Security Project exposes a stable edition marker the watch can pattern-match (a `for-YYYY` slug, or a version on the cover asset such as `2026-12.6`), and whether a category rename/renumbering is detectable from the fetched page. If neither is reliably machine-readable, fall back to a pinned snapshot of the ASI category list, compared against a fetch, flagging any rename or renumbering.
- A first real drift: the watch opens one finding for a revised edition, with no false positive on an unchanged one.

## Reevaluation trigger (mandatory, dated)

Reopen if the OWASP source changes structure so the probe can no longer detect editions, or if the watch proves too noisy (false issues) or silent (a revision it missed).

**Trigger set on**: 2026-12-26 · **Watched via**: the `watch external facts` workflow, and the OWASP Gen AI Security Project source (`genai.owasp.org`).
