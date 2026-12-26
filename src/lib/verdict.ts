/**
 * The verdict, computed apart from the way it is printed.
 *
 * Why this file exists. Until 2026-08-06 the exit code of `runward check` was decided inside
 * `src/commands/check.ts`, interleaved with the rendering, and no unit test imported it: 8.70 % of
 * its lines and 0 % of its functions were covered, and the full mutation pass of ADR-0046 could not
 * reach it, because mutating a file no test imports yields 100 % survivors, which is noise and not a
 * measurement. So the project could say "we measured what our test net catches" everywhere except
 * where the verdict is decided, which is the sentence an assessor finds by crossing ADR-0046 with
 * the source tree, and it is the region the 22 false positives of ADR-0045 lived in.
 *
 * What this module is. A pure function of the mission on disk: it reads, it counts, it returns. It
 * prints nothing, it never touches `process.exitCode`, and it runs no hook. Hooks execute the
 * operator's commands and stay in the command layer; their failure count is an INPUT here, so that
 * the arithmetic that turns three counts into an exit code is testable without spawning anything.
 *
 * What this module is NOT. It is not a second opinion on the verdict, and it must never become one.
 * `check.ts` renders what this returns and exits on `exitCode`. If the two ever disagree, the
 * duplicated logic is the defect, not the disagreement.
 *
 * The order of the sections below is the order the gate prints them, deliberately: a reader
 * comparing this file to the output should not have to reorder anything in their head, and the
 * golden comparison that guarded this extraction rests on that correspondence.
 */
import { join } from "node:path";
import { analyze, THROUGH_PHASE_IDS, type GapReport, type ArtifactState, type InProgressCause } from "./mission.js";
import {
  conformance, driftReport, unratifiedAdrs, ruleSignatures, ratificationLedger, ratificationRows, unboundRatifications, charterActGaps, missionSample, GATED_DELIVERABLES, deliverablesReport,
  type Violation, type UnboundCause, type RatificationLedger, type RatificationRow, type CharterGap, type DeclaredDeliverableGap,
} from "./conformance.js";
import { readCharter, assuranceReading, CHARTER_FILE, DELEGATION_STAGE1_BANNER, CHARTER_BANNER, type ActClass, type AssuranceReading } from "./delegation.js";
import { SAMPLE_BANNER, RANDOMNESS_DECLARED, unsampledLine, type SampleState, type SampleStatus } from "./delegation-sample.js";
import { evidenceReport, verifyEvidenceLock, evidenceBreakdown, requiresLedger, requiresReading, requiresReport, prosePointerLedger, committedJUnitLedger } from "./evidence.js";
import { readWorkflowContracts, producesGateJoin } from "./workflow-contract.js";
import { structureContractOptIn, regulatedOptIn, artifactState, PHASES } from "./mission.js";
import { corpusDivergence } from "./scaffold-lock.js";
import { ruleSetDir, readRuleSet } from "./rules.js";
import { TEMPLATES } from "./paths.js";
import { analyzeDelivery, type AnalysisReading } from "./analyze.js";
import { REQUIRED_LEVELS, levelRequiredOf, levelsReading, lockRequiredLevel, type LevelsReading, type RequiredLevel } from "./evidence-levels.js";

export interface DeliverableRow {
  phase: string;
  artifact: string;
  relPath: string;
  state: ArtifactState;
  /** WHY, when `state` is `in-progress` — placeholders left, or content below the divergence floor.
   *  Additive (ADR-0030): `state` keeps its meaning; this says which of its two causes fired, so a
   *  run stops telling an operator to look for placeholders their file does not contain. */
  cause: InProgressCause;
}

/** One gated deliverable, after conformance + evidence + drift have been joined. */
export interface GatedResult {
  label: string;
  expectedCount: number;
  violations: Violation[];
  /** True when the deliverable contributed nothing at all and the gate skipped it entirely. */
  skipped: boolean;
}

export interface Verdict {
  report: GapReport;
  deliverables: DeliverableRow[];
  /** Deliverables not in the `filled` state. Gates every phase, with or without --strict. */
  gaps: number;
  /** Everything --strict adds: conformance, evidence, drift, corpus, seal, unratified ADRs. */
  strictGaps: number;
  /** The same number, BROKEN DOWN. `strictGaps` alone was rendered as "N floor rule-conformance
   *  gap(s)" whatever it counted, so a broken seal printed a rule-conformance gap in a phase and
   *  the Next line said "Fill the deliverable(s) named above" with none named and all of them
   *  filled — the operator was sent to fix something that was not wrong. Measured 2026-08-26.
   *  The parts must sum to `strictGaps`; a test asserts it, so a new contributor to the total
   *  cannot land unnamed. */
  strictBreakdown: { conformance: number; corpus: number; seal: number; unratified: number;
    /** ADR-0066: proposed rows awaiting ratification — refused like every strict gap, counted
     *  apart so the summary names what the gate is waiting for. */
    proposed: number;
    /** ADR-0080: decided rows with no ratification bound to their content, under the regulated
     *  tier only. Not `unratified`, which counts ADRs. */
    unboundRows: number;
    /** ADR-0088 decision 5: what the delegation charter names — its own defects, a class it may not
     *  delegate, and agent ratifications it does not cover. 0 when the mission has no charter. */
    charter: number;
    /** ADR-0118: the built-in analyzers' findings on the delivered code. Present only when the mission
     *  pins an analysis policy (and the run is strict), so every other mission's object keeps its keys. */
    analysis?: number;
    /** ADR-0131: decisions whose `**Delivers**` pointers are missing or uncited, counted under strict.
     *  Present only when at least one decision carries the label, so a run without one keeps its keys. */
    declaredDeliverables?: number };
  /** ADR-0088 decision 5: the delegation charter as the gate read it, or null when the mission has
   *  none (and then nothing else in this verdict changes). Read with or without --strict, because
   *  its banner is a disclosure every surface prints; `gaps` is a strict reading and is absent
   *  without --strict. Declared by the audited party: the banner says so. */
  delegation: DelegationReading | null;
  /** The ratification posture (ADR-0066), disclosed and never gating: how the decided rows were
   *  ratified, and how many carry no trace. Zeroes without --strict — the ledger is a strict
   *  reading, like everything the manifests carry. */
  ratification: RatificationLedger;
  /** ADR-0095 decision 1: the same ledger row by row (`ratification.byRow` in the payload). A
   *  separate member, so every surface that copies `ratification` keeps its bytes. Empty without
   *  --strict, like the counts. */
  ratificationRows: RatificationRow[];
  /** ADR-0080: the regulated tier. `on` is the mission's committed opt-in; `unbound` lists the
   *  decided rows whose ratification does not bind to their current content, and COUNTS against
   *  the verdict under --strict. Empty without --strict or without the opt-in. */
  regulated: { on: boolean; unbound: Array<{ deliverable: string; rule: string; cause: UnboundCause }> };
  /** Applied rows whose rule requires an evidence NATURE (requires: junit | sarif | …) the cited
   *  evidence does not carry (chantier 7). Disclosed today, blocking at the armed tier
   *  (ADR-0065). Empty without --strict. */
  requiresUnmet: Array<{ deliverable: string; rule: string; requires: string; declaredIn?: string }>;
  /** RWD-2026-0110: pointer spellings a cell carries in prose, where the grammar reads none.
   *  Disclosed, never counted — the fix that stopped manufacturing phantom pointers must not be
   *  able to swallow a real one without saying so. */
  prosePointers: Array<{ deliverable: string; rule: string; spelling: string }>;
  /** ADR-0098 option B: the applied rows judged on a committed JUnit report, and the reports they
   *  cite (project-relative). Disclosed, never counted: the gate reads the case a report records and
   *  cannot say how old the report is, so it says how many rows rest on one. No new read (no git,
   *  no clock, no mtime). Empty without --strict. */
  committedJUnit: { rows: Array<{ deliverable: string; rule: string; reports: string[] }>; reports: string[] };
  /** ADR-0067 (W3): what the workflow contracts declare and how the tree answers. Surfaced
   *  always; gating only under the mission's opt-in. Empty without --strict. */
  workflowContract: { gating: boolean; malformed: string[]; joinBreaks: string[]; unmetRequires: string[] };
  /** ADR-0118: the delivered code read against what the mission declares, under the analysis policy
   *  its scaffold-lock pins. Null without --strict or without the pin. Its `findings` count against
   *  the verdict (`strictBreakdown.analysis`); its `hypotheses` never do (ADR-0041). */
  analysis: AnalysisReading | null;
  /** Gated deliverables that were actually examined. `0` means no CRITICAL/HIGH rule is mapped. */
  checked: number;
  gated: GatedResult[];
  corpus: ReturnType<typeof corpusDivergence>;
  breakdown: ReturnType<typeof evidenceBreakdown>;
  seal: ReturnType<typeof verifyEvidenceLock>;
  unratified: ReturnType<typeof unratifiedAdrs>;
  /** ADR-0131: the declared deliverables a decision promised and did not deliver, one gap per
   *  undelivered promise. Empty without --strict or without any `**Delivers**` decision. */
  declaredDeliverables: DeclaredDeliverableGap[];
  /** CRITICAL/HIGH rules in the corpus, and how many the gate actually demands. */
  criticalScope: { total: number; mapped: number; unmapped: string[] };
  /**
   * ADR-0053: the declared construction horizon (`--through`), or null when absent. `report`'s
   * `currentPhase`/`steadyState` stay the true whole-arc values regardless, so a prefix verdict is
   * never readable as "mission complete".
   */
  through: string | null;
  horizon: { phase: string; index: number; deferred: DeliverableRow[] } | null;
  /** Deliverables in phases beyond the horizon, excluded from `gaps`. 0 without `--through`. */
  deferredGaps: number;
  /** ADR-0114: the level of proof this strict verdict required, and whether it is met. Null
   *  without --strict, where no row is read. `clean` keeps its meaning (no gap); the level is
   *  answered beside it, and a clean verdict that does not meet it exits `LEVEL_NOT_MET_EXIT`. */
  require: { level: RequiredLevel; met: boolean } | null;
  /** ADR-0119 and ADR-0120 decision 6: each applied row at its level of proof, the run Statements read
   *  beside the cited reports and what of their binding holds. Computed only under --strict when the run
   *  requires `re-derived` or `attested`; null otherwise, so every other verdict keeps its shape. */
  levels: LevelsReading | null;
  clean: boolean;
  exitCode: 0 | 1 | typeof LEVEL_NOT_MET_EXIT;
}

/**
 * ADR-0114: the level of proof a strict verdict requires, the Jest shape ADR-0060 wrote for a refusal
 * of the vacuous green. `mechanical`, the default of a full strict verdict: at least one `applied`
 * row carries a pointer the gate opened and checked (`evidence.typed > 0`). `traced`: every row may
 * rest on judgment, the green every runward gave before ADR-0114, now asked for by name. Ordered from
 * the least to the most demanding, so a later level slots in by rank: ADR-0119 adds `re-derived` and
 * `attested` above them (evidence-levels.ts, where the ladder is defined and read).
 */
export { REQUIRED_LEVELS, type RequiredLevel };

/** ADR-0114: the exit code of a verdict with no gap that does not meet its required level. pytest's
 *  code for "no tests were collected": neither 1, which says gaps, nor 0, which says verified. */
export const LEVEL_NOT_MET_EXIT = 5;

/** The level a run requires: the one it names, else `traced` for a prefix verdict (ADR-0053: a horizon
 *  speaks for progress, never a crossing), else the one the mission's lock asks for (ADR-0119 decision
 *  4: never for a prefix), else `mechanical`, the default of a full strict verdict. */
export function requiredLevel(opts: Pick<VerdictOptions, "require" | "through">, lock: RequiredLevel | null = null): RequiredLevel {
  return opts.require ?? (opts.through != null ? "traced" : lock ?? "mechanical");
}

/** Where the level of a run comes from (ADR-0119 decision 4, ADR-0119 decision 6's `levels.source`). */
export function requiredLevelSource(opts: Pick<VerdictOptions, "require" | "through">, lock: RequiredLevel | null = null): "flag" | "lock" | "default" {
  return opts.require !== undefined ? "flag" : opts.through == null && lock !== null ? "lock" : "default";
}

/** The level the mission's lock asks for, when it asks for one that is a level; an invalid value is
 *  `check`'s to refuse before any verdict (exit 2), never read here as a weaker one. */
export function lockLevelOf(missionDir: string): RequiredLevel | null {
  const r = lockRequiredLevel(missionDir);
  return r && "level" in r ? r.level : null;
}

/** Does a breakdown meet the level? `mechanical` asks for one applied row the gate verified, and every
 *  level above it includes it. `re-derived` and `attested` are answered by the levels reading
 *  (`levelsReading`, ADR-0119), never by this count alone. */
export function levelMet(level: RequiredLevel, breakdown: Pick<Verdict["breakdown"], "typed">, levels: Pick<LevelsReading, "met"> | null = null): boolean {
  if (level === "traced") return true;
  if (level === "mechanical") return breakdown.typed > 0;
  return breakdown.typed > 0 && levels !== null && levels.met;
}

/**
 * The words and the exit code of a verdict, read by every surface that states them (`check`, its
 * JSON payload and attestation, `verify`, `report`, `status`, the compliance pack): gaps first,
 * then the level. One function, so no surface says "clean" over a run that exits 5.
 */
export function verdictOutcome(clean: boolean, require: Verdict["require"]): { verdict: "clean" | "gaps" | "level-not-met"; exitCode: 0 | 1 | typeof LEVEL_NOT_MET_EXIT } {
  if (!clean) return { verdict: "gaps", exitCode: 1 };
  if (require && !require.met) return { verdict: "level-not-met", exitCode: LEVEL_NOT_MET_EXIT };
  return { verdict: "clean", exitCode: 0 };
}

/** The charter's reading, as `check --json`, SARIF, `report` and `verify` carry it. */
export interface DelegationReading {
  file: string;
  /** ADR-0088 decision 1 and 5, at the character. Stage 1's sentence holds whatever the charter
   *  declares: no stage-2 evidence is read by this version, so nothing here says otherwise. */
  banner: string[];
  stage: 1 | 2 | null;
  accountable: string | null;
  delegates: string[];
  classes: Record<ActClass, string | null>;
  effective: string | null;
  expires: string | null;
  preMerge: { paths: string[]; events: string[] };
  /** ADR-0088 decision 6: the weekly sample, read from the ledger's content alone. */
  sample: SampleReading;
  /** ADR-0095 decision 3 (shape) and ADR-0090 decision 2 (computation): the assurance mode in force.
   *  Read with or without --strict, like the banner it sits beside. */
  assurance: AssuranceReading;
  /** Strict only: each gap the charter names, counted in `strictBreakdown.charter`. */
  gaps?: CharterGap[];
}

/** The sample ledger as the gate read it (delegation-sample.ts). Read with or without --strict: the
 *  « unsampled since » line is a disclosure every surface prints (decision 7). */
export interface SampleReading {
  file: string;
  present: boolean;
  /** « sample: declared human, not proved » and what the randomness is worth, when a ledger exists. */
  banner: string[];
  /** The end of the last sample that counts, else the charter's `effective:`. */
  coveredUntil: string | null;
  /** The latest date the tree declares: the only "now" the gate has. */
  latest: string | null;
  missed: number;
  /** « unsampled since <date> », or null when no period is missed. */
  notice: string | null;
  samples: Array<{ period: string; start: string | null; end: string; status: SampleStatus; items: number; seeds: number; caught: number; rejected: number; reviewer: string | null }>;
}

function sampleReading(s: SampleState): SampleReading {
  return {
    file: s.ledger.file, present: s.ledger.present,
    banner: s.ledger.present ? [SAMPLE_BANNER, RANDOMNESS_DECLARED] : [],
    coveredUntil: s.ledger.coveredUntil, latest: s.latest, missed: s.missed,
    notice: s.unsampledSince === null ? null : unsampledLine(s.unsampledSince),
    samples: s.ledger.samples.map((x) => ({ period: x.period, start: x.start, end: x.end, status: x.status, items: x.items, seeds: x.seeds, caught: x.caught, rejected: x.rejected.length, reviewer: x.reviewer })),
  };
}

export interface VerdictOptions {
  strict?: boolean;
  /**
   * Under --freeze the old seal is being REPLACED, not verified. Verifying it would make
   * re-sealing impossible: a changed sealed file reddens the gate that freeze requires green.
   * Everything else must still be green to seal.
   */
  freeze?: boolean;
  /** Hooks run in the command layer; only how many failed reaches the verdict. */
  hookFailed?: number;
  /**
   * ADR-0053: a declared construction horizon. When set to a presence phase-id
   * (`THROUGH_PHASE_IDS`), the deliverable and gated-conformance counters judge only phases up to
   * and including it; phases beyond it are deferred, never certified. The phase-GLOBAL checks
   * (corpus, seal, unratified ADRs) are NOT scoped by it, so the horizon is a floor the whole
   * prefix must hold, not a ceiling that hides a regression below it.
   */
  through?: string;
  /** ADR-0114: the level of proof required (`--require`); absent, `requiredLevel` decides. */
  require?: RequiredLevel;
}

/**
 * ADR-0053: map a gated-deliverable phase (conformance.ts `GATED_DELIVERABLES`) onto the
 * presence-horizon ordinal a `--through <id>` declares. Topology folds onto architect: it is a
 * gated deliverable with no presence-phase-id of its own, so a broken execution-topology.md is
 * judged AT `--through architect`, never exempted. This fold is load-bearing — a match by raw
 * phase-string would silently exempt the topology manifest inside the certified prefix.
 */
const GATED_TO_PRESENCE: Record<string, string> = {
  architect: "architect", topology: "architect", floor: "floor", govern: "govern", handover: "handover",
};
function gatedOrdinal(gatedPhase: string): number {
  return THROUGH_PHASE_IDS.indexOf(GATED_TO_PRESENCE[gatedPhase] ?? gatedPhase);
}

/** ADR-0053: the fold every strict reading applies under a declared horizon, for a reading made
 *  outside `computeVerdict` (the level printed on every strict run, ADR-0119). */
export function withinHorizon(throughIndex: number | null): ((gatedPhase: string) => boolean) | undefined {
  return throughIndex === null ? undefined : (phase) => gatedOrdinal(phase) <= throughIndex;
}

/**
 * The CRITICAL/HIGH rules the gate never asks about, counted from the corpus it judges against.
 *
 * The conformance section prints "Architect: 6 rule(s) accounted for … Govern: 12 rule(s) accounted
 * for" and stops there, which reads as though the critical set were covered. Measured on the shipped
 * corpus, 2026-08-08: **45 rules are CRITICAL or HIGH and only 31 are mapped to a gated phase.** The
 * other 14 are never demanded, and five of them are CRITICAL, including the pre-production security
 * and resilience checklists.
 *
 * That is a scope decision, not a defect: a rule with `phases: []` is documentation the operator may
 * apply without the gate ever asking. What was a defect is leaving it unsaid, so the only honest
 * sentence — "the 31 CRITICAL/HIGH rules mapped to the five gated phases each have a row" — could
 * not be written by a reader of the output.
 */
function unmappedCriticalRules(missionDir: string): { total: number; mapped: number; unmapped: string[] } {
  const { dir } = ruleSetDir(missionDir);
  const rules = readRuleSet(dir).filter((r) => r.impact === "CRITICAL" || r.impact === "HIGH");
  const unmapped = rules.filter((r) => r.phases.length === 0).map((r) => r.slug);
  return { total: rules.length, mapped: rules.length - unmapped.length, unmapped };
}

/**
 * Deliverables carry the gate with or without --strict: a phase never closes without its artifact.
 *
 * ADR-0053: `throughIndex` is the presence ordinal of a declared horizon, or null. Rows for phases
 * beyond it are still returned (the render and `deliverables[]` stay complete and honest) but their
 * gaps go to `deferredGaps`, not `gaps`, so they neither gate nor hide: the deferred set is surfaced
 * explicitly, never conflated with "crossed".
 */
function countGaps(report: GapReport, throughIndex: number | null): {
  rows: DeliverableRow[]; gaps: number; deferred: DeliverableRow[]; deferredGaps: number;
} {
  const rows: DeliverableRow[] = [];
  const deferred: DeliverableRow[] = [];
  let gaps = 0;
  let deferredGaps = 0;
  report.phases.forEach((phase, idx) => {
    const beyondHorizon = throughIndex !== null && idx > throughIndex;
    for (const { artifact, state, cause } of phase.artifacts) {
      const row: DeliverableRow = { phase: phase.spec.label, artifact: artifact.label, relPath: artifact.relPath, state, cause };
      rows.push(row);
      if (beyondHorizon) {
        deferred.push(row);
        if (state !== "filled") deferredGaps++;
      } else if (state !== "filled") {
        gaps++;
      }
    }
  });
  return { rows, gaps, deferred, deferredGaps };
}

/**
 * The three layers that judge a gated deliverable, joined into one verdict:
 * conformance (the manifest rows), evidence (ADR-0019/0020: does the pointer open and match), and
 * drift (blocking since ADR-0021: has the cited evidence moved since it was sealed).
 */
function judgeGated(mission: string, throughIndex: number | null): { gated: GatedResult[]; checked: number; strictGaps: number } {
  const signatures = ruleSignatures(mission);
  // ADR-0115: the natures the rule set requires and the journal declares uncarriable, read once for
  // every deliverable below, as the signatures are.
  const requires = requiresReading(mission);
  const gated: GatedResult[] = [];
  let checked = 0;
  let strictGaps = 0;

  for (const { phase, deliverable, label } of GATED_DELIVERABLES) {
    // ADR-0053: a gated deliverable beyond the declared horizon is deferred, not judged. The fold is
    // explicit (`gatedOrdinal`): topology is judged at `--through architect`, never exempted.
    if (throughIndex !== null && gatedOrdinal(phase) > throughIndex) continue;
    const { expected, violations } = conformance(mission, phase, deliverable);
    // RWD-2026-0149: every refusal carries its kind. The evidence layer names the two it can tell
    // apart structurally (a dead pointer, the template's own cell); the rest of its family is one
    // kind, and the problem text says which check refused.
    violations.push(...evidenceReport(mission, deliverable, signatures).map((v) => ({ ...v, kind: v.kind ?? "evidence-refused" as const })));
    // ADR-0115 decision 4: a rule's required kind of evidence, refused on the row when no pointer
    // carries it and the mission's journal does not declare it uncarriable.
    violations.push(...requiresReport(mission, deliverable, requires));
    // A `proposed:applied` row was refused as "awaits ratification" and nothing else: its pointer
    // was never opened, so a dead one surfaced only inside `ratify`, in front of the person asked to
    // sign — while the agent that wrote it, the only one placed to fix it, read "wait" and stopped
    // (RWD-2026-0133). The same evidence checks run on the proposal and are said IN its refusal:
    // one row, one violation, so the proposed count and the gap total do not move. The kind of
    // evidence its rule requires is one of them (ADR-0115): ratified as it stands, the row would be
    // refused for it on the next run.
    const proposedEvidence = [...evidenceReport(mission, deliverable, signatures, { proposed: true }),
      ...requiresReport(mission, deliverable, requires, { proposed: true })];
    for (const v of violations) {
      if (v.kind !== "proposed") continue;
      const problems = proposedEvidence.filter((e) => e.rule === v.rule).map((e) => e.problem);
      if (problems.length) v.problem += `. Its evidence does not hold yet, fix it before anyone ratifies: ${problems.join("; ")}`;
    }
    violations.push(...driftReport(mission, deliverable));

    // Non-vacuity (ADR-0002): when no rule is currently mapped to a phase, `conformance()` still
    // raises a `(mapping)` violation if the mapping was stripped below its pinned floor. Skip only
    // when there is genuinely nothing to report, never when that signal is present.
    if (expected.length === 0 && violations.length === 0) {
      gated.push({ label, expectedCount: 0, violations: [], skipped: true });
      continue;
    }
    checked++;
    strictGaps += violations.length;
    gated.push({ label, expectedCount: expected.length, violations, skipped: false });
  }
  return { gated, checked, strictGaps };
}

/**
 * The arithmetic that turns three counts into an exit code, in ONE place.
 *
 * It is exported because the command cannot call `computeVerdict` last: the `after` hooks run
 * once the report has been rendered, so their failures land after the reading. The alternative was
 * to re-write `gaps === 0 && strictGaps === 0 && hookFailed === 0` at the bottom of `check.ts`,
 * which is how two copies of a rule start drifting apart. There is one copy, and both callers use
 * it.
 *
 * Every term is a gate in its own right. A deliverable still a raw template closes nothing, with or
 * without --strict. A strict gap is a CRITICAL/HIGH rule unaccounted for, a pointer that does not
 * open, evidence that drifted, a corpus that moved, a broken seal, or an unratified decision. A
 * failed hook is the operator's own check saying no, and runward does not overrule it.
 */
/** The summary's naming arithmetic, factored so check's render and gate-hook's refusal say the
 *  SAME failure (the "NAME WHAT FAILED" rule, single implementation). Hook failures are the
 *  caller's to append — they are not the verdict's to know. */
export function verdictSummaryParts(v: Verdict): string[] {
  const b = v.strictBreakdown;
  const parts: string[] = [];
  if (v.gaps) parts.push(`${v.gaps} deliverable(s) not filled`);
  if (b.conformance) parts.push(`${b.conformance} rule-conformance gap(s)`);
  if (b.proposed) parts.push(`${b.proposed} proposed row(s) awaiting ratification`);
  if (b.corpus) parts.push(`${b.corpus} rule-corpus divergence(s)`);
  if (b.seal) parts.push(`${b.seal} sealed evidence file(s) changed`);
  if (b.unratified) parts.push(`${b.unratified} unratified decision(s)`);
  if (b.unboundRows) parts.push(`${b.unboundRows} decided row(s) not ratified (regulated tier)`);
  if (b.charter) parts.push(`${b.charter} delegation-charter gap(s)`);
  if (b.analysis) parts.push(`${b.analysis} delivered-code finding(s) (built-in analyzers)`);
  if (b.declaredDeliverables) parts.push(`${b.declaredDeliverables} declared deliverable(s) missing`);
  const wc = v.workflowContract;
  const wcBreaks = wc.malformed.length + wc.joinBreaks.length + wc.unmetRequires.length;
  if (wc.gating && wcBreaks) parts.push(`${wcBreaks} workflow-contract break(s)`);
  return parts;
}

export function verdictFrom(gaps: number, strictGaps: number, hookFailed: number): { clean: boolean; exitCode: 0 | 1 } {
  const clean = gaps === 0 && strictGaps === 0 && hookFailed === 0;
  return { clean, exitCode: clean ? 0 : 1 };
}

/**
 * Compute the verdict. Reads the mission on disk; prints nothing; returns everything the renderer
 * needs and the exit code the command must exit on.
 */
export function computeVerdict(mission: string, opts: VerdictOptions = {}): Verdict {
  const report = analyze(mission);
  // ADR-0053: resolve the declared horizon to a presence ordinal, fail-loud on an unknown id. A
  // missing id must never fall through to "-1", which would defer every phase and manufacture the
  // silent all-green the CLI's `choices()` validation exists to prevent.
  const throughIndex = opts.through != null ? THROUGH_PHASE_IDS.indexOf(opts.through) : null;
  if (opts.through != null && throughIndex === -1) {
    throw new Error(`unknown --through phase '${opts.through}'; valid: ${THROUGH_PHASE_IDS.join(", ")}`);
  }
  const { rows, gaps, deferred, deferredGaps } = countGaps(report, throughIndex);

  let strictGaps = 0;
  const strictBreakdown: Verdict["strictBreakdown"] = { conformance: 0, corpus: 0, seal: 0, unratified: 0, proposed: 0, unboundRows: 0, charter: 0 };
  // ADR-0088 decision 5: read always (its banner is a disclosure); judged under --strict below.
  const charter = readCharter(mission);
  // ADR-0088 decision 6: the sample ledger, from the tree's content alone (no git, no clock).
  const sample = charter === null ? null : missionSample(mission, charter);
  const delegation: DelegationReading | null = charter === null || sample === null ? null : {
    file: `runward/${CHARTER_FILE}`,
    banner: [DELEGATION_STAGE1_BANNER, CHARTER_BANNER],
    stage: charter.stage, accountable: charter.accountable, delegates: charter.delegates, classes: charter.classes,
    effective: charter.effective, expires: charter.expires, preMerge: charter.preMerge,
    sample: sampleReading(sample),
    // The sampled sentence's last clause reads the latest sample that reached an outcome the
    // sentence names (passed, rejected, control missed), or the « unsampled since » notice.
    assurance: assuranceReading(charter, {
      unsampledSince: sample.unsampledSince,
      lastStatus: [...sample.ledger.samples].reverse().find((x) => x.status === "passed" || x.status === "rejected" || x.status === "control-missed")?.status ?? null,
      coveredUntil: sample.ledger.coveredUntil,
    }),
  };
  const regulated: Verdict["regulated"] = { on: regulatedOptIn(mission), unbound: [] };
  let checked = 0;
  let gated: GatedResult[] = [];
  // Defaults for the non-strict path: every strict-only reading is empty rather than absent, so a
  // consumer never has to test which mode produced the object.
  let corpus: Verdict["corpus"] = { status: "package", edited: [], missing: [], extra: [] };
  let breakdown = { rows: 0, applied: 0, deviated: 0, na: 0, typed: 0, prose: 0, signed: 0, proseRows: [], duplicated: [], evidenceFiles: { total: 0, external: 0 } } as Verdict["breakdown"];
  let seal: Verdict["seal"] = { present: false, count: 0, violations: [] };
  let unratified: Verdict["unratified"] = [];
  let criticalScope: Verdict["criticalScope"] = { total: 0, mapped: 0, unmapped: [] };
  let analysis: AnalysisReading | null = null;
  let declaredDeliverables: DeclaredDeliverableGap[] = [];

  if (opts.strict) {
    const g = judgeGated(mission, throughIndex);
    gated = g.gated;
    checked = g.checked;
    strictGaps += g.strictGaps;
    // ADR-0066: proposals are strict gaps (the exit code moves) and their own family (the
    // summary and the machine payload count them apart from ordinary conformance gaps).
    const proposedHere = g.gated.flatMap((x) => x.violations).filter((v) => v.kind === "proposed").length;
    strictBreakdown.proposed += proposedHere;
    strictBreakdown.conformance += g.strictGaps - proposedHere;

    // The corpus the gate judges against belongs to the audited party. ADR-0002's floor is an
    // invariant of CARDINALITY, so substitution and fabrication passed it untouched: an audit made
    // this gate exit 0 on 36 rule files containing the word "ok". `scaffold-lock.json` already held
    // the hash of every rule runward wrote; nothing read it here. Now the verdict does.
    corpus = corpusDivergence(mission, join(TEMPLATES, "rules"));
    if (corpus.status === "verifiable") {
      strictGaps += corpus.missing.length + corpus.edited.length + corpus.extra.length;
      strictBreakdown.corpus += corpus.missing.length + corpus.edited.length + corpus.extra.length;
    } else if (corpus.status === "unrecorded") {
      // A mission that keeps its own rule copy and carries no lock cannot have its corpus checked.
      // That used to be a warning in the text and nothing in the verdict, and the two are not the
      // same thing: `scaffold-lock.json` lives in the audited repository, so "this mission predates
      // the lock" is indistinguishable from "someone deleted the lock". Measured on 2026-08-06
      // against the published 0.33.0: 64 rule files reduced to the word "ok" exit 1 with the lock
      // present and **exit 0** with the lock removed, which is ADR-0045 class 1 reopened by deleting
      // one file the audited party owns.
      //
      // ADR-0045's own words: where the gate cannot verify, it says so IN THE RUN. The run is the
      // exit code, not the prose beside it. A legacy mission is one `runward update` away from being
      // recorded, and a mission with no local copy at all stays `package` and costs nothing, so the
      // honest configuration is never the one punished here.
      strictGaps += 1;
      strictBreakdown.corpus += 1;
    }

    breakdown = evidenceBreakdown(mission);

    seal = opts.freeze ? { present: false, count: 0, violations: [] } : verifyEvidenceLock(mission);
    // `present` gates the whole seal section, in the render AND here. One mutation of that field
    // turned a tampered sealed mission from exit 1 into exit 0 with the violations neither printed
    // nor counted, and nothing in the suite reddened (RWD-2026-0010, closed by
    // test/unit/evidence-lock.test.js). The coupling is deliberate: an absent seal is not a silent
    // pass, it is the absence of a claim.
    if (seal.present) { strictGaps += seal.violations.length; strictBreakdown.seal += seal.violations.length; }

    unratified = unratifiedAdrs(mission);
    strictGaps += unratified.length;
    strictBreakdown.unratified += unratified.length;

    // ADR-0131: a decision that names what it delivers must deliver it. Presence resolves every
    // `**Delivers**` pointer (project-relative); citation requires every `test:` name to appear on an
    // applied row. One `deliverable-missing` gap per undelivered promise, refused, exit 1. Opt-in: a
    // mission with no such decision keeps its counts and its payload.
    declaredDeliverables = deliverablesReport(mission);
    if (declaredDeliverables.length > 0) {
      strictGaps += declaredDeliverables.length;
      strictBreakdown.declaredDeliverables = declaredDeliverables.length;
    }

    // ADR-0080, part 1: under the mission's regulated opt-in, a decided row counts only when a
    // ratification binds to its current content. A record, not a proof of the gesture.
    if (regulated.on) {
      // ADR-0053: the same horizon judgeGated folds — a deferred deliverable is not judged here either.
      regulated.unbound = unboundRatifications(mission,
        throughIndex === null ? undefined : (phase) => gatedOrdinal(phase) <= throughIndex);
      strictGaps += regulated.unbound.length;
      strictBreakdown.unboundRows += regulated.unbound.length;
    }

    // ADR-0088 decision 5: the charter is declared, and the gate reads it. Each defect of the charter
    // and each agent ratification it does not cover is a named strict gap. No clock: expiry is read
    // against the dates the ratification entries declare (charterActGaps), so the same tree gives
    // the same verdict on any day (ADR-0054). The horizon folds as for the regulated rows.
    // ADR-0088 decision 6: a sample record that does not re-perform is a gap on the ledger; an agent
    // act after two missed periods, or by a delegate whose class a sample suspended, a gap on its row.
    if (charter !== null && delegation !== null && sample !== null) {
      delegation.gaps = [
        ...charter.problems.map((p) => ({ kind: p.kind, problem: p.problem })),
        ...sample.ledger.problems.map((p) => ({ kind: "sample-malformed" as const, problem: p, file: sample.ledger.file })),
        ...charterActGaps(mission, charter, throughIndex === null ? undefined : (phase) => gatedOrdinal(phase) <= throughIndex, sample),
      ];
      strictGaps += delegation.gaps.length;
      strictBreakdown.charter += delegation.gaps.length;
    }

    // Reported, never gated: a rule the corpus does not map to a phase is documentation, and turning
    // it into a gap would red every honest mission on day one. What it must not do is stay invisible.
    criticalScope = unmappedCriticalRules(mission);

    // ADR-0118: under the mission's pinned analysis policy, the delivered code is read against what the
    // mission declares. Phase-global like the corpus and the seal: a horizon does not scope it.
    analysis = analyzeDelivery(mission);
    if (analysis) {
      strictGaps += analysis.findings.length;
      strictBreakdown.analysis = analysis.findings.length;
    }
  }

  const horizon = opts.through != null && throughIndex !== null
    ? { phase: opts.through, index: throughIndex, deferred }
    : null;

  // ADR-0066: a strict reading, like everything the manifests carry — the presence gate does not
  // open deliverables it does not judge.
  const ratification = opts.strict
    ? ratificationLedger(mission)
    : { rows: 0, lineByLine: 0, enBloc: 0, blind: 0, untraced: 0 };
  const ratificationByRow = opts.strict ? ratificationRows(mission) : [];
  const requiresUnmet = opts.strict ? requiresLedger(mission) : [];
  const prosePointers = opts.strict ? prosePointerLedger(mission) : [];
  const committedJUnit = opts.strict
    ? committedJUnitLedger(mission, throughIndex === null ? undefined : (phase) => gatedOrdinal(phase) <= throughIndex)
    : { rows: [], reports: [] };

  // ADR-0067 (W3): the gate reads the workflow contracts. Malformed contracts and join breaks
  // surface always (a broken promise is never a silence); under the mission's opt-in they gate.
  // A contract's `requires` are judged only when its own phase's gated deliverable is being
  // judged — a floor contract does not demand framing on a mission still framing.
  const workflowContract: { gating: boolean; malformed: string[]; joinBreaks: string[]; unmetRequires: string[] } =
    { gating: false, malformed: [], joinBreaks: [], unmetRequires: [] };
  if (opts.strict) {
    const contracts = readWorkflowContracts(mission);
    for (const { file, contract } of contracts) {
      if (contract) for (const m of contract.malformed) workflowContract.malformed.push(`${file}: ${m}`);
    }
    workflowContract.joinBreaks = producesGateJoin(contracts);
    const stateOf = new Map<string, string>();
    for (const ph of PHASES) for (const a of ph.artifacts) stateOf.set(`runward/${a.relPath}`, artifactState(mission, a));
    for (const { file, contract } of contracts) {
      if (!contract || contract.gate !== "strict") continue;
      // judged when at least one of its gated produces is filled — the procedure claims to be done
      const claimed = contract.produces.some((p) => p.gated && stateOf.get(p.path) === "filled");
      if (!claimed) continue;
      for (const r of contract.requires) {
        const st = stateOf.get(r);
        if (st !== undefined && st !== "filled") {
          workflowContract.unmetRequires.push(`${file}: requires ${r}, which reads ${st} — the procedure's own precondition, declared in its contract`);
        }
      }
    }
    workflowContract.gating = structureContractOptIn(mission);
    if (workflowContract.gating) {
      strictGaps += workflowContract.malformed.length + workflowContract.joinBreaks.length + workflowContract.unmetRequires.length;
    }
  }

  // RWD-2026-0120. The verdict is computed LAST, once every term has reached `strictGaps`. It was
  // computed before the workflow-contract term above was added, so on a mission that opted in, a
  // broken contract made `check` exit 1 (check.ts recounts) while this verdict still read clean:
  // `verify` re-derived "clean" and rejected an honest attestation, and the readiness packs printed
  // "clean (exit 0, 1 conformance gap)". One verdict, read by every consumer.
  const { clean } = verdictFrom(gaps, strictGaps, opts.hookFailed ?? 0);
  // ADR-0119: `re-derived` and `attested` read each applied row at its level of proof, and the run
  // Statements beside the reports the rows cite (ADR-0120 decision 6). Only when the run requires one of
  // them: every other verdict reads the same files it read before.
  const lock = opts.strict ? lockLevelOf(mission) : null;
  const level = requiredLevel(opts, lock);
  const levels: LevelsReading | null = opts.strict && (level === "re-derived" || level === "attested")
    ? levelsReading(mission, {
        required: level, source: requiredLevelSource(opts, lock),
        mechanical: breakdown.typed > 0, proseRows: breakdown.proseRows, analysis,
        inHorizon: throughIndex === null ? undefined : (phase) => gatedOrdinal(phase) <= throughIndex,
      })
    : null;
  // ADR-0119 decision 4: a `re-derived` the lock asks for, on a territory in a language the analyzers do
  // not read, requires `mechanical` instead, and says so (`levels.fallback`); the level met is never
  // overstated. An `attested` the lock asks for keeps its name; only its static half falls.
  const effective: RequiredLevel = levels ? levelRequiredOf(levels) : level;
  // ADR-0114: the level is read from the count the run prints (`evidence.typed`), never a second one.
  const require: Verdict["require"] = opts.strict
    ? { level: effective, met: effective === "mechanical" ? levelMet("mechanical", breakdown) : levelMet(level, breakdown, levels) }
    : null;
  const { exitCode } = verdictOutcome(clean, require);

  return {
    report, deliverables: rows, gaps, strictGaps, strictBreakdown, checked, gated, ratification, ratificationRows: ratificationByRow, regulated, requiresUnmet, prosePointers, committedJUnit, delegation,
    corpus, breakdown, seal, unratified, declaredDeliverables, criticalScope,
    workflowContract, analysis,
    through: opts.through ?? null, horizon, deferredGaps,
    require, levels,
    clean, exitCode,
  };
}
