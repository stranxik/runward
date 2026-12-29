# ADR-0135: Every check is recorded where it runs, and a refusal is counted only under the version that made it

**Date**: 2026-12-29
**Status**: accepted (2026-12-29) — ratified by the maintainer in chat on 2026-12-29, as proposed. The aim was theirs
the same day: « il faudra enregistrer chaque passage à partir de maintenant ». It amends
[ADR-0093](ADR-0093-what-runward-shows-is-assembled-from-files-the-cli-writes-a-customer-run-satellite-verifies-a-hosted-product-is-separate.md)
decisions 5 and 7, by dated note there. An agent wrote this record; the maintainer decided. The code comes after
0.48.0.

## Context

runward says it refuses what is claimed and not true. Nothing it writes shows what it refused: `check` answers for
the tree in front of it, and once the gap is closed no trace is left.

A read-only trial on 2026-12-29 looked for the past refusals of two projects, runward and Dropyour:

- 2,584 commits were judged by a published runward: for Dropyour the version its lockfile pins, for runward the
  last one published. 172 older commits were not judged, because runward before 0.19 has no `--json`.
- 25 episodes came out, an episode being a refusal present on a commit and on none of its parents. 8 of them were
  made by the trial itself: runward's tree was ahead of the published version that judged it.
- 17 were real: 13 sealed files changed, 2 rows changed after they were ratified, 1 cited test that did not exist,
  1 empty deliverable.
- The two CI runs in which runward's own gate step failed are both among them.

Two things follow. **The history of commits is nearly empty of refusals**, because an agent that is refused repairs
before it commits. And **the version matters**: judged by today's build, Dropyour shows 19 `requires-unmet` that
its pinned version never raised. ADR-0093 decision 5 has `ledger replay` judge with "today's runward".

ADR-0093 decision 7 already describes an event stream. It is off unless a path is given, so the runs that matter
most, those of an agent at work, would not be recorded.

## Options considered

1. **Keep the stream opt-in.** Nothing changes for anyone; nothing is recorded either.
2. **Write the journal in `runward/` and commit it.** It travels with the project. But each run dirties the tree,
   two branches conflict on it, and the file sits in what the gate reads.
3. **Write it in the repository's git directory, on for a new mission (recommended).** It is outside the working
   tree, shared by the worktrees of one clone, never committed by accident, and gone with the clone.
4. **Send it to a service.** Refused: `check` opens no network (ADR-0001).

## Decision

1. **`check --strict` and `gate-hook` append one line per run** to `runward/runs.jsonl` inside the git common
   directory. The path is found by reading files, without running git. With no git directory nothing is recorded,
   and `status` says so. `--events <file>` (ADR-0093 decision 7) still names another place, for a CI to keep.
2. **On for a new mission, asked for by an existing one.** `runward init` writes `"journal": "local"` in
   `runward/scaffold-lock.json`. A mission without that line is not recorded; `runward update` does not add it.
3. **A line says what was judged and what was answered**: time, runward version, commit, digest of the mission
   state, exit code, verdict, and for each refusal its kind, rule, file and text. Whether the tree had uncommitted
   changes is `not-observed`: `check` runs no git. Each line carries the digest of the line before it.
4. **The journal has no effect on the verdict.** Output and exit code are byte-identical with it, without it, and
   when writing it fails. The gate never reads it.
5. **`runward ledger export` writes the readable document**, Markdown or JSON, from the journal: each refusal, when
   it appeared, when it was gone, and how long that took. The operator chooses whether to commit it. It groups by
   what happened and prints no total alone: work not finished, evidence changed, evidence that does not exist.
6. **A refusal counts only under the version that made it.** Each line and each replayed record names its version.
   `ledger replay` with another version than the one the commit pins labels its records `judged-by-another-version`,
   and the export lists them apart, never among refusals. runward downloads no old version: the operator points to
   one.
7. **What the document says of itself**: it is declared, not proved, since whoever holds the clone can edit or
   delete it, and the chain shows an edit inside, not a cut at the end. It is no rate of efficacy: nobody knows how
   many errors there were. It does not list what runward let through.

## Alternatives discarded

- **Recording for existing missions too.** An upgrade would start writing refusal text to disk unasked.
- **Recording plain `check`.** It is an audit one runs while filling the documents; every line would read "not
  finished".
- **A tick to mark a refusal as wrong, set by the agent.** The one refused would judge the refusal. The operator may
  add a note to the exported document.

## Consequences

- `check --strict` gains a write outside the mission. The README and the threat model say so, with how to turn it off.
- The text of a refusal can hold a path or a test's name. It stays on the machine unless the operator exports it.
- The journal grows: it is cut to a new file at 10 MB, and the export reads them all.
- A run in a throwaway CI checkout is lost unless the CI keeps the file.

## What would settle it

- On a mission with the journal on, a planted false pointer, refused then repaired, appears in the export with both
  times.
- The outputs of `check --strict` and `gate-hook` are byte-identical with the journal, without it, and with a
  directory that cannot be written.
- Two worktrees writing at once lose no line.
- An edited line is found, and the document says a cut end is not.
- Dropyour replayed with today's build shows its 19 `requires-unmet` apart, and none among the refusals.

## Reevaluation trigger (mandatory, dated)

Reopen if any of:
- after 30 days on two real missions, the export shows nothing that the history of commits does not;
- an operator reports a run slowed or a verdict moved by the journal;
- a refusal's text is found to carry a secret.

**Trigger set on**: 2026-12-29 · **Watched via**: the export of runward's own mission and of Dropyour's, read
2027-01-31.

## References

- [ADR-0001](ADR-0001-enforce-declared-rule-conformance-at-the-gate.md), [ADR-0054](ADR-0054-the-runtime-boundary-is-explicit.md),
  [ADR-0093](ADR-0093-what-runward-shows-is-assembled-from-files-the-cli-writes-a-customer-run-satellite-verifies-a-hosted-product-is-separate.md)
