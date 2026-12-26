// The decisions `check` makes AROUND the verdict, moved where a test can reach them.
//
// [ADR-0047](../../docs/adr/ADR-0047-the-verdict-is-computed-where-a-test-can-reach-it.md) moved the
// verdict itself out of the command. It left everything the command decides on the way in and on the
// way out: which flag combinations are misuse, whether output is for a human or a machine, and the
// exact shape of the machine payload — which is the contract of
// [ADR-0030](../../docs/adr/ADR-0030-the-machine-surface-is-a-contract.md), read by a CI or an agent
// that cannot cross-check it against anything.
//
// Measured 2026-08-24: `checkCommand` was a single 442-line function with 79 decision-bearing lines
// interleaved with 69 rendering lines, reachable only by spawning the CLI, and a mutation sample of
// the slice where the exit code is chosen scored 26 %. Rendering is not the problem — prose has no
// business being pinned by a test. The problem is that the decisions could not be exercised without
// it.
//
// Nothing here renders, reads the filesystem, or exits the process. `optionFault` RETURNS the fault
// rather than printing and exiting, so a test can ask what a flag combination means without
// spawning a process and reading stderr.

import { resolve } from "node:path";
import { GATED_DELIVERABLES, UNBOUND_CAUSE_TEXT } from "./conformance.js";
import { requiredLevel, verdictOutcome, type RequiredLevel, type Verdict } from "./verdict.js";
import { PHASES, type GapReport } from "./mission.js";
import { analysisPayload } from "./analyze.js";
import { levelsPayload } from "./evidence-levels.js";

/** Everything `check` accepts, exactly as commander hands it over. */
export interface CheckOptions {
  path?: string;
  strict?: boolean;
  hooks?: boolean;
  coverage?: boolean;
  freeze?: boolean;
  json?: boolean;
  through?: string;
  attest?: boolean;
  sarif?: boolean;
  vsa?: boolean;
  resourceUri?: string;
  /** ADR-0089: write the witness of the strict verdict to this file. */
  witness?: string;
  /** ADR-0096: write the verdict as a Code Quality report (CodeClimate-shaped JSON) to this file. */
  codequality?: string;
  /** ADR-0096: write the verdict as a JUnit XML report to this file. */
  junit?: string;
  /** ADR-0113 decision 5: with --attest, also bind the files the project delivers as a second subject. */
  wholeTree?: boolean;
  /** ADR-0114: the level of proof the strict verdict requires (`mechanical` | `traced`). */
  require?: string;
}

/**
 * A flag combination that cannot mean anything, and the sentence that says why.
 *
 * The sentence is the whole of it. This interface used to carry a `flags` field beside it, naming
 * the combination a second time in a shorter form; the call site printed the message and nothing
 * ever read the field. The mutation campaign of 2026-08-28 is what said so out loud: three of the
 * four surviving mutants of this module sat on those three strings, and each was filed `equivalent`
 * — no test could distinguish them because no code path could. An `equivalent` that exists because
 * a field is dead is not a gap in the net, it is a gap in the code, and the answer to "nothing can
 * tell these apart" is to have one of them rather than a test for the other.
 */
export interface OptionFault {
  message: string;
}

/**
 * The fault in a flag combination, or null when there is none.
 *
 * Misuse exits 2, like any bad flag combination — never 1, which would read as a failed gate.
 */
export function optionFault(opts: CheckOptions): OptionFault | null {
  // ADR-0053: a declared horizon judges only a prefix; a seal is taken on a complete crossing. The two
  // are mutually exclusive by construction — sealing a partial arc would read like completion, the
  // precise false green this mode refuses.
  if (opts.through && opts.freeze) {
    return {
      message: "`--through` cannot be combined with `--freeze`: a seal is taken on a complete crossing, and a declared horizon judges only a prefix. Seal the whole arc (drop --through), or drop --freeze.",
    };
  }
  // ADR-0089: a witness is the facts a STRICT verdict relied on. Without --strict there are no
  // manifests read, so a witness would be empty and read as a re-checkable green. And beside
  // --freeze the run writes the seal mid-way and judges without it: the witness would describe a
  // verdict the next run does not give.
  if (opts.witness !== undefined && opts.freeze) {
    return {
      message: "`--witness` cannot be combined with `--freeze`: a freeze judges the gate without its old seal and then writes a new one, so the witness would describe a verdict the next run does not give. Seal first, then run `runward check --strict --witness <file>`.",
    };
  }
  if (opts.witness !== undefined && !opts.strict) {
    return {
      message: "`--witness` records what a strict verdict relied on: add `--strict` (`runward check --strict --witness <file>`).",
    };
  }
  // ADR-0114: the level of proof is asked of the rows a strict verdict reads; without --strict none is.
  if (opts.require !== undefined && !opts.strict) {
    return {
      message: "`--require` sets the level of proof a strict verdict demands of its rows, and without `--strict` no row is read: add `--strict` (`runward check --strict --require traced`).",
    };
  }
  // ADR-0096: each rendering file is its own document. Two flags naming one path would leave one
  // rendering overwritten by the other, and which one survived would depend on the write order.
  const files = ([["--witness", opts.witness], ["--codequality", opts.codequality], ["--junit", opts.junit]] as const)
    .filter(([, f]) => f !== undefined).map(([flag, f]) => [flag, resolve(f!)] as const);
  for (let i = 0; i < files.length; i++) {
    for (let j = i + 1; j < files.length; j++) {
      if (files[i][1] === files[j][1]) {
        return { message: `${files[i][0]} and ${files[j][0]} name the same file: each writes a different document. Give each its own path.` };
      }
    }
  }
  // `--vsa` without `--resource-uri` is misuse, not a default to invent: the URI names the artifact
  // a policy engine will admit or refuse, and runward has no way to verify a name it guessed.
  if (opts.vsa && !opts.resourceUri) {
    return {
      message: "`--vsa` needs `--resource-uri <uri>`: the VSA names the artifact it is about (a package, image or release URI), and runward reads a working tree — it cannot know where you publish it, and will not guess a name a policy engine would act on.",
    };
  }
  // ADR-0113 decision 5: the delivered tree is a subject of the attestation, and of nothing else. Beside
  // --json it would be silently dropped, and a reader who asked for the whole tree would get a document
  // that binds none of it.
  if (opts.wholeTree && !opts.attest) {
    return {
      message: "`--whole-tree` binds the files the project delivers into the attestation, as its second subject: add `--attest` (`runward check --strict --attest --whole-tree`).",
    };
  }
  // ONE DOCUMENT PER STDOUT. `--json --sarif` emitted a SARIF and silently abandoned the ADR-0030
  // contract at exit 0, so a CI that asked for both got one and could not tell which. Measured
  // 2026-08-26. The resolution was a precedence chain (`vsa` → `sarif` → `attest`) that nothing
  // documented and no consumer could observe. A gate that refuses to guess everywhere else must not
  // guess here: name the conflict and let the operator pick.
  const emissions = ([["--json", opts.json], ["--sarif", opts.sarif], ["--vsa", opts.vsa], ["--attest", opts.attest]] as const)
    .filter(([, on]) => !!on).map(([f]) => f);
  if (emissions.length > 1) {
    return {
      message: `${emissions.join(" and ")} each write a different document to stdout, and only one can. Run \`runward check\` once per document you need.`,
    };
  }
  return null;
}

/** `--freeze` implies `--strict`: a seal is taken on a strict crossing, never on a lenient one. */
export function impliesStrict(opts: CheckOptions): boolean {
  return !!opts.strict || !!opts.freeze;
}

/**
 * The question an attestation records, and nothing of the invocation that asked it (ADR-0113 decision 1).
 *
 * `check --json` echoes `-p <path>` in its Next line, which is right at the terminal that typed it. The
 * attestation carried the same echo, so a red tree attested with `-p .` and without it gave two
 * attestations (measured 2026-11-05: `runward check -p . --strict` against `runward check --strict` in
 * `next.command`, `next.rerun` and `next.text`), and `verify`, which cannot know the path that was typed,
 * could not re-derive those three fields. The attestation's Next line is computed from this instead: the
 * flags that shape the verdict, which the predicate records (`strict`, `through`, the presence of
 * `hooks`), and never the path. `check` and `verify` both call it, so the two cannot disagree.
 */
export function attestedQuestion(opts: Pick<CheckOptions, "strict" | "freeze" | "through" | "hooks" | "require">, lock: RequiredLevel | null = null): CheckOptions {
  // ADR-0114 beside ADR-0113: the level of proof shapes the verdict and the predicate records it
  // (`require.level`), so it is part of the question; it is named only when it is not the level the
  // question implies (`requiredLevel`, the mission's lock included, ADR-0119 decision 4), so
  // `--require mechanical` typed or left out gives one attestation.
  const strict = impliesStrict(opts);
  const level = strict && opts.require && opts.require !== requiredLevel({ through: opts.through }, lock) ? opts.require : undefined;
  return { strict, ...(opts.through ? { through: opts.through } : {}), ...(level ? { require: level } : {}), ...(opts.hooks ? { hooks: true } : {}) };
}

/**
 * The command a red run's "Next" line tells the reader to re-run: the SAME gate that just said no.
 *
 * The line used to read "re-run `runward check`" whatever produced the red. A strict gap, a failed
 * hook or an unratified decision is invisible to the bare command — it judges presence and runs no
 * hook — so the reader who followed the advice to the letter got a green, exit 0, and concluded the
 * gap was closed (RWD-2026-0129, measured 2026-09-27 on `--strict` and on `--hooks`). The flags that
 * shaped the verdict are echoed; the ones that only shape the output (`--json`, `--coverage`, …)
 * are not, and `--freeze` is echoed as the `--strict` it implies, never as a second seal attempt.
 */
export function rerunCommand(opts: CheckOptions): string {
  const parts = ["runward check"];
  if (opts.path) parts.push(`-p ${opts.path}`);
  if (impliesStrict(opts)) parts.push("--strict");
  if (opts.through) parts.push(`--through ${opts.through}`);
  if (opts.require) parts.push(`--require ${opts.require}`);
  if (opts.hooks) parts.push("--hooks");
  return parts.join(" ");
}

/** One run of text in the "Next" line: plain, a command to type, or muted commentary. */
export interface NextSegment { text: string; tone?: "command" | "muted" }

/**
 * The next gesture, as the terminal's "Next" line prints it and as `--json` publishes it.
 *
 * `check` has always told the reader what to do next, but only in prose: the comment above the
 * render said "name the next gesture, so the operating agent can hand the human a decision", and an
 * agent reading `--json` had to rebuild it from the counts (RWD-2026-0145). ONE implementation now
 * yields both: the terminal colours the segments, the payload joins them. `action` is a stable
 * identifier to branch on; `command` is the first command the line names; `rerun` is the gate that
 * said no (null on a green run, where nothing is re-run).
 */
export interface NextStep { action: string; command: string; rerun: string | null; segments: NextSegment[] }

export function nextStep(
  v: { gaps: number; strictGaps: number; hookFailed: number; breakdown: Verdict["strictBreakdown"]; levelNotMet?: boolean; level?: string | null },
  opts: CheckOptions,
): NextStep {
  const cmd = (text: string): NextSegment => ({ text, tone: "command" });
  const muted = (text: string): NextSegment => ({ text, tone: "muted" });
  const plain = (text: string): NextSegment => ({ text });
  // ADR-0119: no gap, and some applied row is below `re-derived` or `attested`. The rows and what holds
  // each are listed under `levels.below`; the way up is named, and the lower level too, by name.
  if (v.levelNotMet && v.gaps === 0 && v.strictGaps === 0 && v.hookFailed === 0 && (v.level === "re-derived" || v.level === "attested")) {
    const rerun = rerunCommand(opts);
    const lower = rerunCommand({ ...opts, require: v.level === "attested" ? "re-derived" : "mechanical" });
    return v.level === "attested"
      ? {
          action: "attest-the-execution", command: rerun, rerun,
          segments: [plain("Bind the execution evidence each listed row cites: run its tests and tools with runward-run in a CI job the agent cannot change, commit the reports, the run Statement and the signature bundle the signing job writes beside them (runward ADR-0120), then re-run "), cmd(rerun),
            plain(" "), muted("(the rows below the level are under `levels.below` in --json)"), plain("; or require the level below, by name: "), cmd(lower), plain(".")],
        }
      : {
          action: "re-derive-the-rows", command: rerun, rerun,
          segments: [plain("Give each listed row a pointer the gate can open, and analyse the declared territory under a pinned policy (`\"analysis\"` in runward/scaffold-lock.json, runward ADR-0118), then re-run "), cmd(rerun),
            plain(" "), muted("(the rows below the level are under `levels.below` in --json)"), plain("; or require the level below, by name: "), cmd(lower), plain(".")],
        };
  }
  // ADR-0114: no gap, and nothing the gate verified reaches the required level. Two ways out, both
  // named: give one row something the gate can open, or ask for the traced green by name.
  if (v.levelNotMet && v.gaps === 0 && v.strictGaps === 0 && v.hookFailed === 0) {
    const rerun = rerunCommand(opts);
    const traced = rerunCommand({ ...opts, require: "traced" });
    return {
      action: "verify-a-row", command: rerun, rerun,
      segments: [plain("Point at least one applied row at the code, test or report that applies its rule ("), cmd("file:PATH[:LINE][#SYMBOL]"), plain(", "), cmd("test:PATH[::NAME]"), plain(", "), cmd("adr:NNNN"),
        plain("), then re-run "), cmd(rerun), plain("; or accept a green that rests on judgment alone, by name: "), cmd(traced), plain(".")],
    };
  }
  if (v.gaps === 0 && v.strictGaps === 0 && v.hookFailed === 0) {
    return {
      action: "assemble-evidence-pack", command: "runward compliance <regime>", rerun: null,
      segments: [plain("Assemble the evidence pack with "), cmd("runward compliance <regime>"), plain(" "),
        muted("(iso-42001 · nist-ai-rmf · eu-ai-act), or"), plain(" "), cmd("runward status"), plain(" "), muted("for a handover snapshot.")],
    };
  }
  // The gesture has to match what actually failed. "Fill the deliverable(s) named above" was
  // printed for a seal drift, with every deliverable filled and none named.
  // And the command it names has to be the gate that said no: "re-run runward check" after a
  // --strict or --hooks red ran a gate that cannot see the failure, and came back green
  // (RWD-2026-0129).
  const b = v.breakdown;
  const rerun = rerunCommand(opts);
  const then = (lead: string, action: string): Pick<NextStep, "action" | "command" | "segments"> =>
    ({ action, command: rerun, segments: [plain(`${lead}, then re-run `), cmd(rerun), plain(".")] });
  // The seal is re-set by `--freeze`, which refuses a red gate: proposing it while anything else is
  // open sent the reader to a command that answers "refusing to seal a red gate". So the dedicated
  // re-seal gesture is for a run where the seal is the ONLY thing that moved; otherwise the line names
  // the other gap first and says the seal follows (an adopter's report, 2026-10-22: with the
  // pre-commit hook installed, a commit that touches sealed evidence is refused, and the re-seal has
  // to happen before that commit, with the lock committed beside the change).
  const freeze = freezeCommand(opts);
  const sealOnly = !v.gaps && !v.hookFailed && b.seal > 0 && v.strictGaps === b.seal;
  const step: Pick<NextStep, "action" | "command" | "segments"> = v.gaps
    ? b.conformance
      ? then("Fill the deliverable(s) named above and close the rule-conformance gap(s)", "fill-deliverables-and-close-conformance-gaps")
      : then("Fill the deliverable(s) named above", "fill-deliverables")
    : sealOnly
      ? { action: "reseal-evidence", command: freeze,
          segments: [plain(`Only the seal moved: ${b.seal} sealed evidence file(s) changed since it was set. Review them `), muted("(git diff on the files named above)"),
            plain("; if the change is intended, re-seal with "), cmd(freeze), plain(" and commit runward/evidence-lock.json in the same commit as the change. If it is not, restore the files.")] }
      : b.corpus
        ? { action: "reconcile-corpus", command: "runward update",
            segments: [plain("Reconcile the rule corpus named above — "), cmd("runward update"), plain(" for a rule runward moved, "), cmd("runward update --corpus <path>"), plain(" for one your organisation vendors.")] }
        : b.unratified
          ? then("Ratify the decision(s) named above", "ratify-decisions")
          : b.conformance
            ? then("Close the rule-conformance gap(s) named above", "close-conformance-gaps")
            // After conformance, never before: ratifying a row the gate still refuses binds it, and
            // fixing it afterwards rewrites it and unbinds it again — the operator ratifies twice.
            : b.unboundRows
              ? { action: "ratify-decided-rows", command: "runward ratify --decided",
                  segments: [plain("Ratify the decided row(s) named above with "), cmd("runward ratify --decided"), plain(", then re-run "), cmd(rerun), plain(".")] }
              // ADR-0088 decision 5: the charter is the maintainer's to fix or renew (class R); an agent
              // ratification it does not cover is re-ratified by a delegate or a person.
              : b.charter
                ? then("Fix runward/delegation.md, run the period's sample (runward sample), or re-ratify the row(s) it does not cover, as named above (the charter is the maintainer's to change)", "fix-delegation-charter")
                // ADR-0118: the code is what breaks the declared invariant, so the code is what changes;
                // an allowance with its reason is the other honest answer, written where a reviewer reads it.
                : b.analysis
                  ? then("Change the code the analyzers named above, or allow it in runward/analysis.md with the reason it is legitimate", "fix-analysis-findings")
                : v.hookFailed
                ? then("Fix the failing hook(s) in runward/hooks.json", "fix-hooks")
                : { action: "rerun", command: rerun, segments: [plain("Re-run "), cmd(rerun), plain(".")] };
  // `status` reads the deliverables and nothing else: it cannot name a strict gap, a seal drift or
  // a failed hook. Pointing there after one of those sent the reader to a screen that answered
  // "delivery arc complete" (RWD-2026-0130), so the pointer is kept only where it is true.
  const statusSeesIt = v.gaps > 0 && v.strictGaps === 0 && v.hookFailed === 0;
  const sealToo = b.seal > 0 && !sealOnly
    ? [plain(" The seal moved too: once the gate is otherwise green, review the changed evidence and re-seal with "), cmd(freeze), plain(".")]
    : [];
  return {
    ...step, rerun,
    segments: [...(statusSeesIt ? [...step.segments, plain(" "), cmd("runward status"), plain(" "), muted("names exactly what is open at the current gate.")] : step.segments), ...sealToo],
  };
}

/** The command that re-sets the seal for this mission: `--freeze` implies `--strict`, and refuses
 *  `--through` (ADR-0053), so only the path is carried over. */
export function freezeCommand(opts: CheckOptions): string {
  return ["runward check", ...(opts.path ? [`-p ${opts.path}`] : []), "--freeze"].join(" ");
}

/** The machine form of the Next line: the same segments, joined without colour. */
export function nextPayload(n: NextStep): { action: string; command: string; rerun: string | null; text: string } {
  return { action: n.action, command: n.command, rerun: n.rerun, text: n.segments.map((x) => x.text).join("") };
}

/**
 * What the "Current gate" line (terminal, `--json` `currentGate`, the delivery report) says.
 *
 * `analyze()` names the first open DELIVERABLE phase, or "all gates passed" once every deliverable
 * is filled — a statement about deliverables alone. Printed under a red verdict, the same summary
 * read "Current gate  all gates passed" one line above "! 2 rule-conformance gap(s)", exit 1, and
 * the JSON carried `currentGate: "all gates passed"` beside `verdict: "gaps"` (RWD-2026-0131). The
 * label now says what it measured whenever the verdict disagrees; the green keeps its bytes.
 */
export function currentGateLabel(report: { currentPhase: string; steadyState: boolean }, clean: boolean, redAt: readonly string[] = [], levelNotMet = false, level: string | null = null): string {
  // ADR-0114: "all gates passed" above an exit 5 is the vacuous green this label must not print.
  // ADR-0119: above `mechanical`, an exit 5 says the rows are below the level the run required, not
  // that nothing was verified.
  if (report.steadyState && clean && levelNotMet && (level === "re-derived" || level === "attested")) return `deliverables filled, below the level of proof the run required (${level})`;
  if (report.steadyState && clean && levelNotMet) return "deliverables filled, nothing verified mechanically";
  // "all deliverables filled (verdict: gaps)" was true and read as a contradiction: measured
  // 2026-10-13, a newcomer met "filled" one line above a red exit and had to scroll up to learn
  // where the gate was red. The label now says both halves, and names the phases when it can.
  if (!(report.steadyState && !clean)) return report.currentPhase;
  return redAt.length ? `deliverables filled, gate red at ${redAt.join(", ")}` : "deliverables filled, gate red";
}

/** The phases whose rule-conformance rows the strict verdict refused, in phase order. */
export function redPhases(v: Pick<Verdict, "gated">): string[] {
  return v.gated.filter((g) => !g.skipped && g.violations.length > 0).map((g) => g.label);
}

/**
 * Is this run for a machine?
 *
 * In every machine mode each human line is suppressed and the sole output is one document — the
 * payload, the in-toto Statement wrapping it, the SARIF log, or the VSA. A mutant that made this
 * answer `false` under `--json` would interleave prose into a stream something else is parsing, and
 * no exit code would move.
 */
export function isMachineRun(opts: CheckOptions): boolean {
  return !!opts.json || !!opts.attest || !!opts.sarif || !!opts.vsa;
}

/** What the payload needs that the verdict does not carry. */
export interface PayloadContext {
  version: string;
  missionRoot: string;
  currentGate: string;
  adrCount: number;
  /** The ADR files not counted in adrCount, with the reason (RWD-2026-0172). Emitted only when
   *  non-empty, so every payload without one keeps its bytes (ADR-0030, additive). */
  adrSetAside?: Array<{ adr: string; reason: string }>;
  clean: boolean;
  strict: boolean;
  gaps: number;
  strictGaps: number;
  hookFailed: number;
  /** Present only when the run was asked for --hooks. */
  hooks?: { config: "absent" | "invalid" | "ok"; problem: string | null; failed: Array<{ phase: "before" | "after"; command: string }> };
  deliverables: Verdict["deliverables"];
  /** Since RWD-2026-0149, each row also carries kind, file, line and phaseId (conformanceRowsLocated). */
  conformance: Array<{ scope: string; rule: string; problem: string }> | ConformanceEntry[];
  corpusPin: unknown;
  corpusDrift: unknown;
  gateNonScope: unknown;
  /** The Next line, machine form (RWD-2026-0145). */
  next: ReturnType<typeof nextPayload>;
  /** Present only when the run was asked for --coverage (RWD-2026-0150). */
  coverage?: CoverageSummary;
  /** ADR-0102: cited JUnit reports whose root records failures or errors. Emitted only when
   *  non-empty, so every payload without one keeps its bytes (ADR-0030, additive). */
  junitNotGreen?: Array<{ report: string; failures: number; citedCasesGreen: boolean; pointers: string[] }>;
}

/**
 * `--coverage`, machine form (RWD-2026-0150). The terminal printed the two ratios and the ADRs to
 * ratify; `--coverage --json` carried none of it, so the flag did nothing for an agent. ONE
 * computation feeds the terminal lines and this block. Advisory like the section: never gating.
 */
export interface CoverageSummary {
  deliverables: { filled: number; total: number };
  decisions: { ratified: number; total: number; toRatify: Array<{ file: string; reason: string }> };
}

export function coverageSummary(
  report: Pick<GapReport, "phases">,
  decisions: { total: number; ratified: number; unratified: Array<{ file: string; reason: string }> },
): CoverageSummary {
  let filled = 0, total = 0;
  for (const phase of report.phases) for (const { state } of phase.artifacts) { total++; if (state === "filled") filled++; }
  return {
    deliverables: { filled, total },
    decisions: { ratified: decisions.ratified, total: decisions.total, toRatify: decisions.unratified.map((u) => ({ file: u.file, reason: u.reason })) },
  };
}

/**
 * The deliverable rows with the stable id of their phase (RWD-2026-0151). `phase` is the display
 * label (`1 · Frame`, `5 · Govern (day zero)`) and keeps its bytes (ADR-0030); `phaseId` is the id
 * `check --through` accepts (`frame | architect | floor | govern | handover`). The table joining
 * this vocabulary to `rules --phase` and to `conformance[].scope` is in docs/interop.md.
 */
export function deliverableRowsWithPhaseId<T extends { phase: string }>(rows: T[]): Array<T & { phaseId: string | null }> {
  return rows.map((r) => ({ ...r, phaseId: PHASES.find((p) => p.label === r.phase)?.id ?? null }));
}

/**
 * The strict-conformance rows exactly as `check --strict` publishes them — ONE implementation,
 * consumed by the command that emits the payload and by `verify` that re-derives it.
 *
 * These rows used to be assembled inline in `check.ts`, pushed beside the render as each section
 * printed. That made them the one part of the predicate no other code could recompute, and
 * `verify` silently took them on trust: measured 2026-09-02 by an adversarial investigation, an
 * attestation whose `conformance` table was entirely invented — and whose `deliverables` table
 * described a mission that does not exist — answered `verified: true`, exit 0, because neither
 * field was compared and neither appeared in `notReDerived`. The same single-implementation rule
 * the survivor key follows (ADR-0059 criterion 5, RWD-2026-0090): a shape two sides must agree on
 * is written once, where both can import it.
 *
 * Pure function of the Verdict, in the exact order the render prints: gated violations, corpus,
 * evidence seal, reconstruction lifecycle. Order is meaning here — `verify` compares arrays
 * positionally, and a reorder would be a difference.
 *
 * Since RWD-2026-0149 this is the three-field PROJECTION of `conformanceRowsLocated`, which the
 * payload publishes: kept for the readers built on it (the delivery report) and for `verify` of an
 * attestation produced before the additive fields existed. Both walk `conformanceEntries`, once.
 */
export function conformanceRows(verdict: Verdict): Array<{ scope: string; rule: string; problem: string }> {
  return conformanceEntries(verdict).map(({ scope, rule, problem }) => ({ scope, rule, problem }));
}

/**
 * One strict refusal, with what a machine needs to act on it (RWD-2026-0149, RWD-2026-0151).
 *
 * The table used to stop at `{scope, rule, problem}`: an agent told `scope: "Architect"` had to
 * guess that it meant `runward/architecture.md`, then search the file for the row, and could only
 * tell a proposal from a dead pointer by reading English — while `check --sarif` on the same run
 * already put each refusal on its file and line. The additive fields come from the SAME place the
 * SARIF log reads them: `conformanceFile` for the path and the `LineLocator` for the row, so the
 * two documents cannot disagree about where a refusal lives.
 *
 * - `kind`    stable identifier of the refusal (see ViolationKind, plus the non-manifest scopes:
 *             `corpus-missing` · `corpus-edited` · `corpus-extra` · `corpus-unrecorded` ·
 *             `seal-violation` · `unratified-decision` · `unbound-row` · and, under a delegation
 *             charter, `charter-malformed` · `charter-class-refused` · `charter-stage-unread` ·
 *             `charter-expired` · `agent-not-delegate`; under a pinned analysis policy (ADR-0118),
 *             `analysis-boundary` · `analysis-capability` · `analysis-secret` ·
 *             `analysis-test-integrity` · `analysis-symbol` · `analysis-policy`, with the check id in
 *             `rule`). Values are only ever added.
 * - `file`    repository-relative, `/`-separated, the artifact that carries the refusal (for an
 *             analysis finding, the code file).
 * - `line`    1-based line of the rule's row in that file (for an analysis finding, of the code), or
 *             null when the refusal has no row
 *             (a missing row, a whole-file fact, a rule the file does not list).
 * - `phaseId` the `rules --phase` id of the gated phase (`architect | topology | floor | govern |
 *             handover`), or null for a scope that is not a phase (corpus, seal, reconstruction).
 *             Beside `scope`, never instead of it: `scope` keeps its values (ADR-0030).
 */
export interface ConformanceEntry {
  scope: string; rule: string; problem: string;
  kind: string; file: string; line: number | null; phaseId: string | null;
}

/** Given a repository-relative file and a rule slug, the 1-based line of that rule's row, or null. */
export type LineLocator = (file: string, rule: string) => number | null;

/** The artifact a gated scope's refusals live in: `runward/<deliverable>`, or `runward` when the
 *  label is not a gated deliverable's. ONE mapping, read by the SARIF emitter and by this table. */
export function conformanceFile(label: string): string {
  const meta = GATED_DELIVERABLES.find((x) => x.label === label);
  return meta ? `runward/${meta.deliverable}` : "runward";
}

/** The rows with their location, kind and phase id — the ADR-0030 `conformance` table since
 *  RWD-2026-0149. Without a locator every `line` is null: nothing is guessed. */
export function conformanceRowsLocated(verdict: Verdict, locate: LineLocator = () => null): ConformanceEntry[] {
  return conformanceEntries(verdict).map((e) => ({
    scope: e.scope, rule: e.rule, problem: e.problem, kind: e.kind, file: e.file,
    line: e.rowed ? locate(e.file, e.rule) : e.fixedLine ?? null, phaseId: e.phaseId,
  }));
}

/** The additive keys RWD-2026-0149 put on each row: what `verify` strips from the re-derivation
 *  when an attestation was produced before them. */
export const CONFORMANCE_ADDITIVE_KEYS = ["kind", "file", "line", "phaseId"] as const;

function conformanceEntries(verdict: Verdict): Array<Omit<ConformanceEntry, "line"> & { rowed: boolean; fixedLine?: number | null }> {
  const rows: Array<Omit<ConformanceEntry, "line"> & { rowed: boolean; fixedLine?: number | null }> = [];
  for (const g of verdict.gated) {
    if (g.skipped) continue;
    const meta = GATED_DELIVERABLES.find((x) => x.label === g.label);
    for (const viol of g.violations) {
      rows.push({ scope: g.label, rule: viol.rule, problem: viol.problem, kind: viol.kind ?? "rule-violation",
        file: conformanceFile(g.label), rowed: true, phaseId: meta?.phase ?? null });
    }
  }
  const corpus = verdict.corpus;
  const whole = (scope: string, rule: string, problem: string, kind: string, file: string) =>
    rows.push({ scope, rule, problem, kind, file, rowed: false, phaseId: null });
  if (corpus.status === "verifiable") {
    for (const f of corpus.missing) whole("corpus", f, "rule removed from the mission corpus", "corpus-missing", `runward/rules/${f}`);
    for (const f of corpus.edited) whole("corpus", f, "rule edited since runward wrote it", "corpus-edited", `runward/rules/${f}`);
    for (const f of corpus.extra) whole("corpus", f, "rule not written by runward", "corpus-extra", `runward/rules/${f}`);
  } else if (corpus.status === "unrecorded") {
    whole("corpus", "(corpus)", "rule corpus not recorded: scaffold-lock.json is absent, so the corpus the gate judges against cannot be verified", "corpus-unrecorded", "runward/rules");
  }
  if (verdict.seal.present) {
    for (const v of verdict.seal.violations) whole("evidence-seal", v.rule, v.problem, "seal-violation", "runward/evidence-lock.json");
  }
  for (const u of verdict.unratified) whole("reconstruction", u.file, u.reason, "unratified-decision", `runward/adr/${u.file}`);
  // ADR-0131: a decision's declared deliverable, missing or uncited. One row per undelivered promise,
  // kind `deliverable-missing`, counted like every other conformance row. Present only when a decision
  // carries `**Delivers**`, so every other payload keeps its bytes.
  for (const v of verdict.declaredDeliverables ?? []) {
    whole("deliverables", v.id, v.problem, v.kind, v.file);
  }
  // ADR-0088 decision 5: present only when the mission has a charter, so every other payload keeps
  // its bytes. A defect of the charter lands on the charter; an act it does not cover, on its row.
  for (const c of verdict.delegation?.gaps ?? []) {
    if (c.deliverable !== undefined && c.rule !== undefined) {
      const meta = GATED_DELIVERABLES.find((x) => x.deliverable === c.deliverable);
      rows.push({ scope: "delegation", rule: c.rule, problem: `${c.problem} (${c.deliverable})`, kind: c.kind,
        file: `runward/${c.deliverable}`, rowed: true, phaseId: meta?.phase ?? null });
    } else {
      whole("delegation", c.file ? "(sample)" : "(charter)", c.problem, c.kind, c.file ?? verdict.delegation!.file);
    }
  }
  // ADR-0080: present only under the regulated opt-in, so every other mission's payload keeps its bytes.
  for (const u of verdict.regulated.unbound) {
    const meta = GATED_DELIVERABLES.find((x) => x.deliverable === u.deliverable);
    rows.push({ scope: "ratification", rule: u.rule, problem: `${UNBOUND_CAUSE_TEXT[u.cause]} (${u.deliverable})`,
      kind: "unbound-row", file: `runward/${u.deliverable}`, rowed: true, phaseId: meta?.phase ?? null });
  }
  // ADR-0118: present only when the mission pins an analysis policy. Each finding lands on the file and
  // line of the code that breaks the declared invariant, so `file`/`line` say where to look.
  for (const f of verdict.analysis?.findings ?? []) {
    rows.push({ scope: "analysis", rule: f.check, problem: `${f.path}${f.line ? `:${f.line}` : ""}: ${f.message}`,
      kind: `analysis-${f.family}`, file: f.path, rowed: false, phaseId: null, fixedLine: f.line });
  }
  return rows;
}

/** ADR-0095 decision 2: `gaps.causesByKind`. For each `kind` present in `conformance[]`, sorted by
 *  kind, its count and the indices (0-based, into that array) of the rows it counts. A count never
 *  travels without its list. ONE implementation for `check` and for `verify`, which re-derives it. */
export function causesByKind(rows: ReadonlyArray<{ kind?: string }>): Record<string, { count: number; indices: number[] }> {
  const by = new Map<string, number[]>();
  // A row without `kind` (the three-field projection of an older reader) is grouped under no kind:
  // nothing is guessed for it. `check` always publishes the located rows, which all carry one.
  rows.forEach((r, i) => {
    if (typeof r.kind !== "string") return;
    const l = by.get(r.kind);
    if (l) l.push(i); else by.set(r.kind, [i]);
  });
  return Object.fromEntries([...by.keys()].sort().map((k) => [k, { count: by.get(k)!.length, indices: by.get(k)! }]));
}

/** ADR-0095 decision 1: the `ratification` block of the payload, the counts then `byRow`. ONE
 *  implementation for `check` and for `verify`. */
export function ratificationPayload(verdict: Pick<Verdict, "ratification" | "ratificationRows">): Record<string, unknown> {
  return { ...verdict.ratification, byRow: verdict.ratificationRows ?? [] };
}

/** ADR-0098 option B: the `committedJUnit` block of the payload, ONE implementation for `check` and
 *  for `verify`, which re-derives it. */
export const COMMITTED_JUNIT_FRESHNESS = "not verified by this command";
export function committedJUnitPayload(verdict: Pick<Verdict, "committedJUnit">): { rows: number; reports: string[]; freshness: string } {
  return { rows: verdict.committedJUnit.rows.length, reports: verdict.committedJUnit.reports, freshness: COMMITTED_JUNIT_FRESHNESS };
}

/** ADR-0088 decision 5: the charter block of the payload, ONE implementation for `check` and for
 *  `verify`, which re-derives it. `gaps` only under --strict, like every strict reading. */
export function delegationPayload(verdict: Verdict, strict: boolean): Record<string, unknown> | null {
  const d = verdict.delegation;
  if (!d) return null;
  const { gaps, ...rest } = d;
  return { ...rest, ...(strict ? { gaps: gaps ?? [] } : {}) };
}

/**
 * The ADR-0030 machine payload: what a consumer reads instead of the printed run.
 *
 * Pure, so its shape can be asserted directly. Every field here is something a CI or an agent may
 * branch on, and it cannot cross-check any of them — which is why a wrong count under a right exit
 * code is a defect and not a cosmetic one (RWD-2026-0003 is that failure: answering `n/a` to every
 * rule removed the only vacuity signal the product had, and the emptiest missions produced the most
 * reassuring output).
 */
export function machinePayload(verdict: Verdict, ctx: PayloadContext): Record<string, unknown> {
  return {
    runward: ctx.version,
    mission: ctx.missionRoot,
    currentGate: ctx.currentGate,
    adrCount: ctx.adrCount,
    ...(ctx.adrSetAside && ctx.adrSetAside.length > 0 ? { adrSetAside: ctx.adrSetAside } : {}),
    strict: ctx.strict,
    // ADR-0114: `verdictOutcome`, the one reading of the words and the code: `level-not-met`, exit 5,
    // when no gap stands and the required level of proof (`require`, below) is not met.
    verdict: verdictOutcome(ctx.clean, verdict.require).verdict,
    exitCode: verdictOutcome(ctx.clean, verdict.require).exitCode,
    // HOW THE COUNTS ADD UP (RWD-2026-0146). `deliverables`, `conformance` and `hooks` are disjoint:
    // their sum is what stands between this run and a green. `conformance` is the WHOLE strict count
    // (rule violations, proposals, corpus divergences, seal drift, unratified reconstruction
    // decisions, unbound regulated rows, gating workflow-contract breaks, analysis findings). `proposed` and
    // `unboundRows` are SUBSETS of it, published apart so a consumer can tell which gesture closes
    // them; adding them to `conformance` counts the same rows twice. So are `charter` and `analysis`. `deferred` is outside the
    // verdict (ADR-0053: deliverables beyond a declared --through horizon).
    gaps: {
      deliverables: ctx.gaps,
      conformance: ctx.strictGaps,
      hooks: ctx.hookFailed,
      deferred: verdict.deferredGaps,
      // ADR-0066, additive (ADR-0030): proposals INSIDE `conformance`'s total (a subset, never an
      // addend), counted apart so a consumer can tell "decide these rows" from "ratify these
      // proposals" without parsing prose.
      proposed: verdict.strictBreakdown.proposed,
      // ADR-0080, additive and present only under the regulated opt-in. Also INSIDE `conformance`'s
      // total: each unbound row is one `ratification` row of the `conformance` array.
      ...(verdict.regulated.on && ctx.strict ? { unboundRows: verdict.strictBreakdown.unboundRows } : {}),
      // ADR-0088 decision 5, additive and present only when the mission has a charter. INSIDE
      // `conformance`'s total too: each one is a `delegation` row of the `conformance` array.
      ...(verdict.delegation && ctx.strict ? { charter: verdict.strictBreakdown.charter } : {}),
      // ADR-0118, additive and present only when the mission pins an analysis policy. INSIDE
      // `conformance`'s total too: each finding is an `analysis` row of the `conformance` array.
      ...(verdict.analysis && ctx.strict ? { analysis: verdict.strictBreakdown.analysis ?? 0 } : {}),
      // ADR-0095 decision 2, additive and strict only (like `conformance[]`): the causes grouped by
      // kind, each count with the indices of the `conformance` rows it counts. Last, so every key
      // before it keeps its place.
      ...(ctx.strict ? { causesByKind: causesByKind(ctx.conformance as ReadonlyArray<{ kind?: string }>) } : {}),
    },
    // ADR-0030, additive and present only under --hooks, so every other run keeps its bytes.
    // `gaps.hooks` counted failures and named none: an agent told "1" had to re-run each operator
    // command to learn which one said no, and could not tell "no hooks.json" from "all passed"
    // (RWD-2026-0134..0136). Not re-derived by `verify`: it would require running the commands.
    ...(ctx.hooks ? { hooks: ctx.hooks } : {}),
    deliverables: ctx.deliverables,
    // ADR-0053: additive. `through` is the declared horizon (null without --through); `horizon`
    // surfaces the deferred deliverables as an explicit machine state, so a consumer cannot read a
    // prefix green as mission-complete.
    through: verdict.through,
    horizon: verdict.horizon,
    corpusPin: ctx.corpusPin,
    corpusDrift: ctx.corpusDrift,
    // The strict block is ABSENT without --strict, not empty. An empty `conformance: []` under a
    // lenient run would read as "conformance was checked and found clean", which is the false green
    // this shape refuses: nothing was checked. Absence says so; zero does not.
    ...(ctx.strict ? {
      conformance: ctx.conformance,
      evidence: {
        rows: verdict.breakdown.rows,
        applied: verdict.breakdown.applied,
        deviated: verdict.breakdown.deviated,
        na: verdict.breakdown.na,
        typed: verdict.breakdown.typed,
        prose: verdict.breakdown.prose,
        // RWD-2026-0150, additive: WHICH rows are prose — the list the terminal prints under this
        // count. `prosePointers` below is another notion (pointer spellings read as prose).
        proseRows: verdict.breakdown.proseRows,
        signed: verdict.breakdown.signed,
        // WHERE the evidence lives, so a consumer can tell a substantive crossing from a documentary
        // one. `external: 0` with rows > 0 means every green line rests on the mission's own
        // documents. Counted, never gated (ADR-0054 makes this a documentary gate, so a
        // documentation-only mission is legitimate) — what it may not do is read like more.
        evidenceFiles: verdict.breakdown.evidenceFiles,
        duplicated: verdict.breakdown.duplicated,
      },
      corpus: {
        status: verdict.corpus.status,
        missing: verdict.corpus.missing,
        edited: verdict.corpus.edited,
        extra: verdict.corpus.extra,
      },
      seal: {
        present: verdict.seal.present,
        count: verdict.seal.count,
        sealedAt: verdict.seal.sealedAt ?? null,
        violations: verdict.seal.violations.length,
      },
      criticalScope: verdict.criticalScope,
      // ADR-0066, additive: the ratification posture. Disclosed, never gating; re-derived by
      // `runward verify` like every predicate field.
      // ADR-0095 decision 1, additive: `byRow`, the same ledger row by row, last in the block.
      // `verify` compares it on its own (ratificationPayload), so attestations sealed before it
      // keep verifying.
      ratification: ratificationPayload(verdict),
      // Chantier 7, additive: the unmet required natures. Disclosed, never gating today.
      requiresUnmet: verdict.requiresUnmet,
      // RWD-2026-0110, additive: pointer spellings a cell carries where no path could be, read as
      // prose. Disclosed, never gating. It is here because `check` tells the operator this list is in
      // `--json`, and a surface that promises a field has to carry it.
      prosePointers: verdict.prosePointers,
      // ADR-0067 (W3), additive: what the workflow contracts declare and how the tree answers.
      // `gating` says whether the breaks counted (the mission's hardening opt-in).
      workflowContract: verdict.workflowContract,
      // ADR-0080, additive: the regulated tier, present only when the mission opted in. The forge
      // approval (part 2) is never judged here: this command has no forge to ask.
      ...(verdict.regulated.on ? { regulated: { unbound: verdict.regulated.unbound, forgeApproval: "not verified by this command" } } : {}),
      gateNonScope: ctx.gateNonScope,
      // ADR-0114, additive and strict only: the level of proof this run required (`--require`, or its
      // default) and whether the verdict meets it. `met: false` beside no gap is `level-not-met`, exit 5.
      ...(verdict.require ? { require: verdict.require } : {}),
      // ADR-0098 option B, additive and present only when at least one applied row was judged on a
      // committed JUnit report, so every other payload keeps its bytes. Last in the strict block, so
      // every key before it keeps its place. `rows` counts rows, `reports` lists the reports they
      // cite; `freshness` is a constant: the gate reads the case a report records and never how old
      // the report is (ADR-0054: no git, no clock). Disclosed, never counted against the verdict.
      ...((verdict.committedJUnit?.rows.length ?? 0) > 0 ? { committedJUnit: committedJUnitPayload(verdict) } : {}),
      // ADR-0118, additive and present only when the mission pins an analysis policy, so every other
      // payload keeps its bytes. Last in the strict block. `findings` are counted (`gaps.analysis`, and
      // one `conformance` row each); `hypotheses` and `notAnalyzed` never are.
      ...(verdict.analysis ? { analysis: analysisPayload(verdict.analysis) } : {}),
      // ADR-0119 decision 6 and ADR-0120 decision 6, additive and present only when the run requires
      // `re-derived` or `attested`, so every other payload keeps its bytes. Last in the strict block.
      // Each applied row at its level, each count with its list; the run Statements read beside the
      // cited reports, with their signatures COUNTED (`signatureVerified: false`, always); the expected
      // source set this tree implies, which `runward-run` records and this command re-derives.
      ...(verdict.levels ? { levels: levelsPayload(verdict.levels) } : {}),
    } : {}),
    // RWD-2026-0150, additive and present only under --coverage, so every other run keeps its bytes.
    ...(ctx.coverage ? { coverage: ctx.coverage } : {}),
    // ADR-0088 decision 5, additive and present only when the mission has a charter: the stage
    // banner, with or without --strict, and under --strict the gaps it names.
    ...(verdict.delegation ? { delegation: delegationPayload(verdict, ctx.strict) } : {}),
    // ADR-0102, additive and present only when non-empty: every JUnit report a `test:` pointer cites
    // whose root records failures or errors. `citedCasesGreen: true` is the advisory the terminal
    // prints (the gate reads the cited cases green, the report is not); any entry makes
    // `check --freeze` refuse to seal. Outside the verdict: no count, no exit code moves with it.
    ...(ctx.junitNotGreen && ctx.junitNotGreen.length > 0 ? { junitNotGreen: ctx.junitNotGreen } : {}),
    // RWD-2026-0145, additive (ADR-0030): the terminal's Next line, from the same nextStep(). Last,
    // so every key before it keeps its place.
    next: ctx.next,
  };
}
