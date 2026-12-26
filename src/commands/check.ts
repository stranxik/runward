import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildVerdictStatement, deliveredTreeOf } from "../lib/attestation.js";
import { analyze, declaredMissionName, findMissionRoot, incompleteContracts, inProgressDetail } from "../lib/mission.js";
import { decisionCoverage, rulesDir, UNBOUND_CAUSE_TEXT } from "../lib/conformance.js";
import { GATE_NON_SCOPE, corpusStamp, corpusDrift } from "../lib/rules.js";
import { buildSarif, manifestLineLocator, verdictFindings } from "../lib/sarif.js";
import { buildCodeQuality, buildJUnit, payloadDigest, renderCodeQuality, renderingPathFault } from "../lib/renderings.js";
import { buildVsaStatement } from "../lib/attestation.js";
import { collectEvidenceSeal, renderEvidenceSeal, EVIDENCE_LOCK, citedJUnitNotGreen } from "../lib/evidence.js";
import { attestedQuestion, conformanceRowsLocated, coverageSummary, deliverableRowsWithPhaseId, currentGateLabel, impliesStrict, isMachineRun, machinePayload, nextPayload, nextStep, optionFault, redPhases, rerunCommand } from "../lib/check-contract.js";
import { computeVerdict, verdictFrom, verdictOutcome, verdictSummaryParts, withinHorizon, LEVEL_NOT_MET_EXIT, type RequiredLevel } from "../lib/verdict.js";

import { behavioralProof } from "../lib/behavioral-proof.js";
import { manifestsDigest, verifyFindings, verifyFindingsPath } from "../lib/verify-findings.js";
import { readHooksConfig, runHooks, type HooksConfig, type HookPhase } from "../lib/hooks.js";
import { verifyEvidenceLock } from "../lib/evidence.js";
import { c, createHeader, generationDate, section, status } from "../lib/styles.js";
import { VERSION } from "../lib/paths.js";
import { emitJson, errorPayload } from "../lib/machine-output.js";
import { buildWitness, renderWitness, witnessPathFault, WITNESS_SCHEMA } from "../lib/witness.js";
import { analysisLines } from "../lib/analysis-render.js";
import { levelMetLines, levelNotMetSummary, levelsLines } from "../lib/levels-render.js";
import { REQUIRED_LEVELS, levelMetOf, levelsReading, lockRequiredLevel } from "../lib/evidence-levels.js";

/**
 * Gate audit — the gap analysis: which deliverable, expected at which
 * phase, is present, started, or still a raw template.
 * With --strict, also verifies the rule-conformance manifests (ADR-0001): every
 * CRITICAL/HIGH rule mapped to a build phase must be accounted for, applied
 * evidence must point at something real (ADR-0019/0020/0021 — typed pointers,
 * non-vacuity, signatures, drift, seal). It checks the presence and shape of a
 * traced decision, never the quality of the implementation — that stays the
 * operator's judgment at the gate.
 * With --freeze (implies --strict), a green gate is sealed: the resolvable
 * evidence files are hashed into runward/evidence-lock.json (ADR-0021).
 * With --json, the same verdict is emitted as a stable machine contract (ADR-0030)
 * so an agent drives on data, not scraped text — the exit-code contract is unchanged.
 * Exit codes: 0 = current gate clean, 1 = gaps, 2 = the question could not be asked (no mission, a usage error — ADR-0083),
 * 5 = no gap, and the level of proof the strict verdict requires is not met (ADR-0114: `--require`).
 */
export async function checkCommand(opts: { path?: string; strict?: boolean; hooks?: boolean; coverage?: boolean; freeze?: boolean; json?: boolean; through?: string; attest?: boolean; sarif?: boolean; vsa?: boolean; resourceUri?: string; witness?: string; codequality?: string; junit?: string; wholeTree?: boolean; require?: string }): Promise<void> {
  // The decisions live in check-contract.ts so a test can ask what a flag combination means without
  // spawning a process and reading stderr (ADR-0047, finished 2026-08-24). This function keeps what
  // only a command can do: print, and exit.
  opts.strict = impliesStrict(opts);
  const fault = optionFault(opts);
  if (fault) {
    console.error(status.error(fault.message));
    // ADR-0083: `--json` alone owns a JSON document; beside --sarif/--vsa/--attest the conflict IS
    // the fault, and stdout stays empty so no reader takes one document for another.
    if (opts.json && !opts.sarif && !opts.vsa && !opts.attest) emitJson(errorPayload(VERSION, "usage", fault.message));
    process.exit(2);   // misuse, never 1 — a 1 would read as a failed gate
  }
  const machine = isMachineRun(opts);
  const log = (s = ""): void => { if (!machine) console.log(s); };

  const root = findMissionRoot(resolve(process.cwd(), opts.path ?? "."));
  if (!root) {
    // Only `--json` owns this shape. A consumer that asked for SARIF, a VSA or an in-toto statement
    // was handed a JSON object that parses and is none of them — measured 2026-08-26: `--sarif`
    // outside a mission emitted `{"verdict":"no-mission"}`, which a SARIF reader accepts as a
    // document and then finds no runs in. Emitting NOTHING on stdout makes every parser fail loudly,
    // which is the honest outcome when there is no verdict to render.
    if (opts.json) {
      process.stdout.write(JSON.stringify({ runward: VERSION, mission: null, verdict: "no-mission", error: "no-mission", exitCode: 2 }) + "\n");
    } else if (machine) {
      console.error(status.error("No runward/ mission found here or above. Run `runward init` first. (Nothing was written to stdout: there is no document to emit.)"));
    } else {
      console.error(status.error("No runward/ mission found here or above. Run `runward init` first."));
    }
    process.exit(2);
  }
  const mission = join(root, "runward");
  // ADR-0119 decision 4: the level the mission's lock asks for is a lock opt-in, and a value that is not a
  // level is a misuse (exit 2), refused before the gate runs, never read as a weaker level.
  const lockRead = lockRequiredLevel(mission);
  if (opts.strict && lockRead && "invalid" in lockRead) {
    const msg = `runward/scaffold-lock.json declares \`"requiredLevel": ${JSON.stringify(lockRead.invalid)}\`, which is not a level of proof (${REQUIRED_LEVELS.join(", ")}): the gate refuses rather than guess one (runward ADR-0119).`;
    console.error(status.error(msg));
    if (opts.json && !opts.sarif && !opts.vsa && !opts.attest) emitJson(errorPayload(VERSION, "usage", msg));
    process.exit(2);
  }
  const lockLevel = lockRead && "level" in lockRead ? lockRead.level : null;
  // ADR-0089: a witness path that cannot be written is refused BEFORE the gate runs, so the refusal
  // prints no partial audit and writes nothing. Relative paths are read from the working directory,
  // like a shell redirection.
  const witnessOut = opts.witness === undefined ? null : resolve(process.cwd(), opts.witness);
  if (witnessOut !== null) {
    const wf = witnessPathFault(witnessOut, mission);
    if (wf) {
      console.error(status.error(wf.message));
      if (opts.json && !opts.sarif && !opts.vsa && !opts.attest) emitJson(errorPayload(VERSION, wf.error, wf.message));
      process.exit(2);
    }
  }
  // ADR-0096: the same refusal for the two rendering files, before the gate runs, so a path that
  // cannot be written prints no partial audit and writes nothing.
  const renderingOut: Array<{ flag: "--codequality" | "--junit"; shown: string; abs: string }> = [];
  if (opts.codequality !== undefined) renderingOut.push({ flag: "--codequality", shown: opts.codequality, abs: resolve(process.cwd(), opts.codequality) });
  if (opts.junit !== undefined) renderingOut.push({ flag: "--junit", shown: opts.junit, abs: resolve(process.cwd(), opts.junit) });
  for (const r of renderingOut) {
    const rf = renderingPathFault(r.flag, r.abs, mission);
    if (rf) {
      console.error(status.error(rf.message));
      if (opts.json && !opts.sarif && !opts.vsa && !opts.attest) emitJson(errorPayload(VERSION, rf.error, rf.message));
      process.exit(2);
    }
  }
  const report = analyze(mission);

  log(createHeader(`Runward v${VERSION} — gate audit`, root));

  let hookFailed = 0;
  // Read once, before anything runs: an unreadable or mis-shaped hooks.json used to be skipped in
  // silence and the run came out green with no hook executed (RWD-2026-0134), and an absent file
  // printed nothing at all (RWD-2026-0135). Under --hooks both are said, and a malformed file
  // counts as ONE failure — the operator's proofs did not run.
  const hooksCfg: HooksConfig | null = opts.hooks ? readHooksConfig(mission) : null;
  const hooksFailedList: Array<{ phase: HookPhase; command: string }> = [];
  // Each failed hook is NAMED (RWD-2026-0136): `✗ 1/1 failed` sent the operator to re-run every
  // command by hand to learn which one said no.
  const renderHooks = (phase: HookPhase, r: { ran: number; failed: string[] }) => {
    if (r.ran === 0) return;
    log(section(`Hooks · ${phase}`));
    log("  " + (r.failed.length ? status.error(`${r.failed.length}/${r.ran} failed`) : status.success(`${r.ran} ok`)));
    for (const cmd of r.failed) log(`     ${c.error("✗")} ${c.white(cmd)}`);
    hookFailed += r.failed.length;
    for (const cmd of r.failed) hooksFailedList.push({ phase, command: cmd });
  };
  if (opts.hooks && hooksCfg) {
    if (hooksCfg.state === "absent") {
      log(section("Hooks"));
      log("  " + c.darkGray("◌ --hooks: no runward/hooks.json — no hook ran."));
    } else if (hooksCfg.state === "invalid") {
      log(section("Hooks"));
      log("  " + status.error(`runward/hooks.json: ${hooksCfg.problem} — no hook ran. Fix the file, then re-run \`runward check --hooks\`.`));
      hookFailed += 1;
    }
  }
  if (opts.hooks && hooksCfg) renderHooks("before", runHooks(hooksCfg, "before", root, { quietStdout: !!opts.json }));

  const glyph = {
    "filled": c.success("✓"),
    "in-progress": c.warning("◐"),
    "untouched": c.darkGray("○"),
    "missing": c.error("✗"),
  } as const;
  // ADR-0051 paper cut: `in-progress` has TWO causes and this line named only one, so an operator
  // whose file carries no placeholder was sent looking for something that was not there. The cause
  // now comes from the verdict (computed by the same tests the state uses, never a second reading).
  const legendNote = {
    "filled": "",
    "in-progress": c.warning(" — placeholders remain"),
    "untouched": c.darkGray(" — raw template"),
    "missing": c.error(" — file missing"),
  } as const;

  // ADR-0047: the verdict is computed in src/lib/verdict.ts, which a unit test can import. Nothing
  // below re-decides anything — it renders `v` and, at the end, exits on `v.exitCode`. A second
  // opinion here would be the defect, not a safety net.
  const verdict = computeVerdict(mission, { strict: opts.strict, freeze: opts.freeze, hookFailed, through: opts.through, require: opts.require as RequiredLevel | undefined });
  // The ADR-0030 machine tables, derived from the verdict ONCE and never pushed beside the render.
  // They were collectors populated inline as each section printed, which made them the one slice of
  // the predicate nothing else could recompute — so `verify` took them on trust, and an invented
  // `conformance` table verified (measured 2026-09-02). Derived here, BEFORE `--freeze` reassigns
  // `verdict.seal`, so the payload states what this run judged, not what it wrote afterwards.
  // Each row carries its phase id and, for conformance, its kind, file and line (RWD-2026-0149,
  // RWD-2026-0151) — the file and line from the locator the SARIF log reads.
  const deliverablesData = deliverableRowsWithPhaseId(verdict.deliverables);
  const conformanceData = opts.strict ? conformanceRowsLocated(verdict, manifestLineLocator(mission)) : [];
  const { gaps, strictGaps, checked } = verdict;

  for (const phase of report.phases) {
    log(section(phase.spec.label));
    for (const { artifact, state, cause } of phase.artifacts) {
      // RWD-2026-0105: M1 built the NAMED detail behind every structure cause and nothing read
      // it — the written-rule-nobody-reads family, in the machinery meant to end that family. An
      // invalid-field rendered as "placeholders remain": a false message, with the true one
      // computed and dropped. The detail rides here now; the payload already carried the cause.
      const structureDetail = state === "in-progress" && cause !== null && cause !== "placeholders" && cause !== "below-floor"
        ? inProgressDetail(mission, artifact) : null;
      const note = state === "in-progress"
        ? c.warning(cause === "below-floor"
          ? " — started, but too close to the template to count as filled"
          : structureDetail ? ` — ${structureDetail}` : " — placeholders remain")
        : legendNote[state];
      // RWD-2026-0172: the decision journal names every ADR its reader set aside and why. A journal
      // whose ADRs were all set aside is not a raw template, and a count that dropped one is not
      // silent. Rendered from analyze(), the same reading the count comes from; never a verdict.
      const setAside = artifact.relPath === "adr" ? report.adrSetAside : [];
      const adrNote = setAside.length > 0 && state === "untouched"
        ? c.darkGray(` — no ADR counted, ${setAside.length} set aside`) : note;
      log(`  ${glyph[state]} ${c.white(artifact.label)} ${c.darkGray(`(runward/${artifact.relPath})`)}${adrNote}`);
      for (const s of setAside) log(`      ${c.warning("set aside")} ${c.white(`runward/adr/${s.adr}`)} ${c.darkGray(`— ${s.reason}`)}`);
      // TOR-247: "≥1 filled" is satisfied by one complete contract; the others still missing a
      // section are named here, advisory, so the tick does not stand for all of them.
      if (artifact.relPath === "contracts" && state === "filled") {
        for (const k of incompleteContracts(mission)) log(`      ${c.darkGray("advisory")} ${c.white(`runward/contracts/${k.file}`)} ${c.darkGray(`— section(s) missing: ${k.missing.map((m) => `"## ${m}"`).join(", ")} (does not affect the verdict)`)}`);
      }
    }
  }

  // ADR-0053: the declared-horizon banner, printed loud so a green prefix is never read as a
  // completion. The verdict judges the phases up to `--through`; everything past it is deferred,
  // named here and in the JSON, never conflated with "crossed".
  if (verdict.horizon) {
    const deferredPhases = [...new Set(verdict.horizon.deferred.map((r) => r.phase))];
    log(section(`Construction horizon (--through ${verdict.through})`));
    log(`  ${c.warning("◑")} ${c.white(`prefix verdict through ${verdict.through}`)}${c.darkGray(` — ${verdict.horizon.deferred.length} later deliverable(s) deferred; this is NOT a completion verdict.`)}`);
    if (deferredPhases.length) log(`      ${c.darkGray("deferred: " + deferredPhases.join(", "))}`);
    log(`  ${c.darkGray("The release / merge-to-main gate is always the full")} ${c.primary("runward check --strict")} ${c.darkGray("(no --through). This flag is a construction progress signal, never the sole required release check (ADR-0053).")}`);
  }

  if (opts.strict) {
    log(section("Rule conformance (--strict)"));
    // ONE CAUSE, ONCE. On a mission where 36 rules are missing their row, this loop printed the
    // same 41-word guidance 36 times — 71.6 % of the whole render was one repeated sentence, and
    // everything else the gate had to say drowned in it (RWD-2026-0100). The DIAGNOSIS stays on
    // every line; a guidance clause shared by three or more rows is spelled out once, under the
    // lines it explains. The machine payload keeps the full sentence on every row (ADR-0030
    // unchanged): a consumer reads rows one at a time, a human reads a screen at a time. Problems
    // with no " — " clause are never elided — there would be nothing left to say once.
    {
      const freq = new Map<string, number>();
      for (const g of verdict.gated) {
        if (g.skipped) continue;
        for (const v of g.violations) freq.set(v.problem, (freq.get(v.problem) ?? 0) + 1);
      }
      const elided: string[] = [...freq.keys()].filter((p) => (freq.get(p) ?? 0) >= 3 && p.includes(" — "));
      for (const g of verdict.gated) {
        if (g.skipped) continue;
        if (g.violations.length === 0) {
          log(`  ${status.success(`${g.label}: ${g.expectedCount} rule(s) accounted for`)}`);
        } else {
          for (const viol of g.violations) {
            const brief = elided.includes(viol.problem) ? viol.problem.slice(0, viol.problem.indexOf(" — ")) : viol.problem;
            log(`  ${c.error("✗")} ${c.darkGray(g.label + " · ")}${c.white(viol.rule)}${c.darkGray(" — " + brief)}`);
          }
        }
      }
      // Rows, not rules: one rule gated in two phases is two rows, so "46 rule(s)" sat above
      // "41 of 45 CRITICAL/HIGH rules" with nothing to reconcile them (RWD-2026-0159).
      for (const p of elided) {
        const n = freq.get(p) ?? 0;
        const rules = new Set<string>();
        for (const g of verdict.gated) if (!g.skipped) for (const v of g.violations) if (v.problem === p) rules.add(v.rule);
        const distinct = rules.size < n ? ` (${rules.size} distinct rules: ${n - rules.size} of them are gated in two phases)` : "";
        log(`  ${c.darkGray(`↳ ${n} row(s) above share one cause${distinct} — ${p.slice(p.indexOf(" — ") + 3)}`)}`);
      }
    }
    if (checked === 0) log("  " + c.darkGray("no CRITICAL/HIGH rules mapped to a build phase"));
    // The lines above read as though the critical set were covered. It is not: on the shipped corpus,
    // 45 rules are CRITICAL or HIGH and 31 are mapped to a gated phase. The other 14 are never
    // demanded, five of them CRITICAL. That is a scope decision and it is reported, never gated —
    // turning it into a gap would red every honest mission on day one. Leaving it unsaid was the
    // defect, because it let a reader believe a sentence the output never supported.
    {
      const cs = verdict.criticalScope;
      if (cs.unmapped.length > 0) {
        log(`  ${c.darkGray(`scope: ${cs.mapped} of ${cs.total} CRITICAL/HIGH rules are mapped to a gated phase. The other ${cs.unmapped.length} are never demanded by this gate:`)}`);
        log(`      ${c.darkGray(cs.unmapped.slice(0, 6).join(", ") + (cs.unmapped.length > 6 ? `, … and ${cs.unmapped.length - 6} more (\`runward rules --json\`)` : ""))}`);
      }
    }

    // The corpus the gate judges against belongs to the audited party. ADR-0002's floor is an
    // invariant of CARDINALITY, so substitution and fabrication passed it untouched: an audit made
    // this gate exit 0 on 36 rule files containing the word "ok". `scaffold-lock.json` already held
    // the hash of every rule runward wrote; nothing read it here. Now the verdict does.
    const corpus = verdict.corpus;
    if (corpus.status === "verifiable" && (corpus.edited.length || corpus.missing.length || corpus.extra.length)) {
      log(section("Rule corpus (--strict)"));
      for (const f of corpus.missing) {
        log(`  ${c.error("✗")} ${c.white(f)}${c.darkGray(" — a rule runward wrote is gone from runward/rules/. Restore it with")} ${c.primary("runward update")}${c.darkGray(".")}`);
      }
      for (const f of corpus.edited) {
        log(`  ${c.error("✗")} ${c.white(f)}${c.darkGray(" — edited since runward wrote it (impact, phases or signature may no longer be the shipped ones). Restore it with")} ${c.primary("runward update --force")}${c.darkGray(" — plain")} ${c.primary("runward update")} ${c.darkGray("does not touch a file you changed, and leaves this red exactly as it is.")}`);
      }
      for (const f of corpus.extra) {
        log(`  ${c.error("✗")} ${c.white(f)}${c.darkGray(" — a rule runward never wrote, declaring a gated phase at CRITICAL/HIGH: it would count toward the non-vacuity floor and stand in for a shipped rule. House rules are welcome; give them `phases: []` or a MEDIUM/LOW impact so they do not satisfy the gate on their own.")}`);
        log(`      ${c.darkGray("Remove it from runward/rules/, or — if your organisation owns this rule — vendor your corpus with")} ${c.primary("runward update --corpus <path>")} ${c.darkGray("so the lock records it (ADR-0057). Measured: neither")} ${c.primary("runward update")} ${c.darkGray("nor")} ${c.primary("--force")} ${c.darkGray("clears this one.")}`);
      }      log(`  ${c.darkGray("The gate judges your mission against this corpus. If the corpus moved, the verdict is about something else — each line above carries the gesture that clears it.")}`);
    } else if (corpus.status === "unrecorded") {
      log(section("Rule corpus (--strict)"));
      log(`  ${c.error("✗")} ${c.white("(corpus)")}${c.darkGray(" — this mission keeps its own copy of the rules and carries no scaffold-lock.json, so the gate cannot check that corpus against what runward wrote: it would be judging your mission against rules it cannot vouch for. Run")} ${c.primary("runward update")} ${c.darkGray("once to record it, or remove")} ${c.primary("runward/rules/")} ${c.darkGray("to judge against the installed package instead.")}`);
    }

    // What the gate actually verified, on THIS mission (ADR-0040 applied per-run rather than in
    // the abstract). Accepting prose is a decision, not a defect: an absence cannot be pointed at
    // — "the CLI reads no secret at runtime" has no file to cite, and forcing a pointer there
    // would manufacture the cited-not-applied this tool exists to catch. What WAS a defect is
    // accepting it silently. A field report ran with 0 of 24 rows mechanically verified for
    // months; the number was one line of arithmetic away and nobody printed it. The verdict is
    // unchanged: this counts, it never gates.
    const ev = verdict.breakdown;
    // PRINTED UNCONDITIONALLY. It used to be gated on `applied > 0`, so a mission answering `n/a`
    // to all 36 rules — the emptiest pass an audit could build — removed the only vacuity signal
    // the product has. The worst case must not be the quietest.
    {
      log(section("What this gate verified"));
      log(`  ${c.darkGray(`${ev.applied} applied · ${ev.deviated} deviated · ${ev.na} n/a`)}`);
      // ADR-0114: said whenever no applied row was verified, prose-only rows included, and with the
      // posture of THIS run: refused at `mechanical` (exit 5), or accepted because the run asked for
      // `traced` by name or is a prefix verdict.
      if (ev.typed === 0 && ev.rows > 0) {
        const posture = verdict.require !== null && verdict.require.level !== "traced"
          ? ` — no applied row carries a pointer the gate opened and checked: every row was answered by judgment or set aside. This run requires \`${verdict.require.level}\`${opts.require === undefined ? ", the default of a full strict verdict" : ""}, so it exits 5 (runward ADR-0114).`
          : verdict.through !== null && opts.require === undefined
            ? " — every row was answered by judgment or set aside. A prefix verdict requires `traced` (ADR-0053); the full `runward check --strict` requires `mechanical` and exits 5 on it (runward ADR-0114)."
            : " — every row was answered by judgment or set aside, and this run asked for that by name (`--require traced`): it is not a machine-checked gate (runward ADR-0114).";
        log(`  ${c.warning("!")} ${c.white("nothing was verified mechanically")}${c.darkGray(posture)}`);
      }
      const pct = ev.applied === 0 ? 0 : Math.round((ev.typed / ev.applied) * 100);
      // The percentage is literally true and invites the opposite of the truth. Measured 2026-08-26:
      // a mission with `code/` deleted and every row pointed at one of its own deliverables reads
      // **100%**, while the honest shipped example reads 87% — the emptiest mission producing the
      // most reassuring number, which is RWD-2026-0003's phenomenon exactly. Saying WHERE the
      // checked pointers land costs one clause and removes the inference.
      if (ev.applied > 0) {
        const ef = ev.evidenceFiles;
        const where = ef.total === 0 ? ""
          : ef.external === 0 ? `, all ${ef.total} inside runward/`
            : `, in ${ef.total} file(s) of which ${ef.external} outside runward/`;
        log(`  ${c.white(String(ev.typed))} ${c.darkGray(`of ${ev.applied} \`applied\` row(s) carry a pointer the gate opened and checked`)} ${c.darkGray(`(${pct}%${where})`)}`);
      }
      // ADR-0051 decision 3: how many applied rows rest on a SIGNED rule — the gate checked the
      // evidence's shape, not only that it exists. Counted, never gated. Most rules are unsigned by
      // design (their text prescribes no token), so a low number here is expected, not a failure.
      if (ev.applied > 0) log(`  ${c.white(String(ev.signed))} ${c.darkGray(`of ${ev.applied} \`applied\` row(s) rest on a signed rule — the gate checked the evidence's shape; for the others it verified the evidence exists, not its shape`)}`);
      // ADR-0051 paper cut: counted, never gated (ADR-0004 intact). One artifact CAN legitimately
      // evidence several rules — a threat model does cover more than one security rule. What this
      // usually is, though, is a cell copied down a column while the rules underneath it differ, and
      // the run used to say nothing at all. Naming it lets the operator confirm the reuse is
      // deliberate; it never decides that for them.
      if (ev.duplicated.length > 0) {
        const n = ev.duplicated.reduce((t, d) => t + d.rules.length, 0);
        // The census spans EVERY status since 2026-08-26 (evidence.ts measured 36 `deviated` rows
        // citing one unrelated ADR going unnamed); this sentence still said `applied`, so the first
        // strict run of a fresh mission printed "4 \`applied\` row(s) share" three lines under
        // "0 applied" (RWD-2026-0098). The sentence now claims exactly what the census counts.
        log(`  ${c.warning("!")} ${c.darkGray(`${n} row(s) share ${ev.duplicated.length} identical Evidence cell(s) — legitimate when one artifact really does evidence several rules, and worth a second look otherwise:`)}`);
        for (const d of ev.duplicated.slice(0, 3)) {
          log(`      ${c.darkGray(`${d.rules.map((r) => r.rule).join(", ")} → ${d.evidence.length > 70 ? d.evidence.slice(0, 69) + "…" : d.evidence}`)}`);
        }
        if (ev.duplicated.length > 3) log(`      ${c.darkGray(`+${ev.duplicated.length - 3} more — \`runward check --strict --json\` lists them all.`)}`);
      }
      // THE DISCLAIMER, not a refusal. ADR-0054 makes this a documentary gate and explicitly not a
      // runtime, so a mission that cites only its own documents is legitimate — failing it would
      // contradict the boundary the product declares. What it may not do is read like a substantive
      // crossing. Measured 2026-08-26: delete `code/`, point every applied row at a deliverable, and
      // the pass returned exit 0, verdict `clean`, `22 of 22 typed (100%)`, sealed six files and
      // assembled an ISO 42001 pack — on a mission citing no code, no test and no ADR. The precedent
      // followed here is ISA 705's disclaimer of opinion ("we do not express an opinion"), not
      // pytest's exit 5 or Jest's `--passWithNoTests`: those refuse, and refusing contradicts
      // ADR-0054. The vacuity itself is the one RWD-2026-0003 already named in this product — "the
      // emptiest missions produced the most reassuring output".
      if (ev.rows > 0 && ev.evidenceFiles.external === 0) {
        log(`  ${c.warning("!")} ${c.white("no evidence outside runward/")} ${c.darkGray(`— all ${ev.evidenceFiles.total} file(s) this mission cites live inside the mission directory. The gate verified paperwork about paperwork: nothing here is bound to code, a test or a report. That is a legitimate state for a documentation-only mission and it is NOT a gap; it is also not what a green line usually means, so it is said rather than left to be inferred.`)}`);
      }
      // ADR-0066 disclosure, never gating (ADR-0060's shape): decided rows with no ratification
      // trace. The solo operator who decided their own rows by hand is the legitimate path and
      // pays nothing; an agent-built mission should show zero, and the armed tier may block on it.
      // ADR-0115 decision 4: an applied row that cites another kind of evidence than its rule requires
      // is a conformance gap, refused on its row above (`requires-unmet`), so it is not repeated here.
      // ADR-0075: a gap you can close and a limit you have decided are not the same line. A declared
      // nature stays unmet and listed — a decision an auditor can read and challenge, never an
      // exemption the tool grants — and it is the one this section still says.
      if (verdict.requiresUnmet.length > 0) {
        const declared = verdict.requiresUnmet.filter((u) => u.declaredIn);
        if (declared.length > 0) {
          log(`  ${c.warning("◑")} ${c.darkGray(`${declared.length} required kind(s) of evidence this delivery has DECLARED it cannot provide — still unmet, and the reason is a decision in your journal rather than a gap left open:`)}`);
          for (const u of declared.slice(0, 5)) log(`      ${c.darkGray(`${u.rule} requires ${u.requires} — declared in ${u.declaredIn} (${u.deliverable})`)}`);
          if (declared.length > 5) log(`      ${c.darkGray(`… and ${declared.length - 5} more — \`runward check --strict --json\` lists them all.`)}`);
        }
      }
      // RWD-2026-0110's other half. An Evidence cell may say anything in prose, and since 2026-09-12
      // a `file:`/`test:`/`adr:` spelling whose operand could not be a path is read as prose rather
      // than as a citation. Two very different cells land here and only the operator can tell them
      // apart, so the line names the spelling and says what each case costs instead of guessing which
      // one it is looking at.
      if (verdict.prosePointers.length > 0) {
        log(`  ${c.warning("◑")} ${c.darkGray(`${verdict.prosePointers.length} evidence cell(s) spell a pointer whose operand is not a path, so the gate reads prose, not a citation. Harmless in a sentence that merely contains a colon (\`npm run test:junit\`); if you meant a citation, give it a path — \`file:./Makefile\` rather than \`file:Makefile\` — because the symbol or test name it carries is not being checked:`)}`);
        for (const u of verdict.prosePointers.slice(0, 5)) log(`      ${c.darkGray(`${u.rule} — \`${u.spelling}\` (${u.deliverable})`)}`);
        if (verdict.prosePointers.length > 5) log(`      ${c.darkGray(`… and ${verdict.prosePointers.length - 5} more — \`runward check --strict --json\` lists them all.`)}`);
      }
      // ADR-0098 option B: a `test:` pointer at a committed JUnit report is judged on the case the
      // report RECORDS, and the report carries no commit and no date. The gate cannot say how old it
      // is without a read ADR-0054 refuses (git, the clock) or one that is not the tree (mtimes), so
      // it says how many rows rest on one, on every run, and where the freshness guard belongs.
      // Disclosed, never counted: the verdict and the exit code do not move.
      if (verdict.committedJUnit.rows.length > 0) {
        const cj = verdict.committedJUnit;
        const shown = cj.reports.slice(0, 3).join(", ") + (cj.reports.length > 3 ? `, +${cj.reports.length - 3} more` : "");
        log(`  ${c.darkGray(`◌ ${cj.rows.length} row(s) judged on a committed JUnit report (${shown}) — its freshness is not verified by this command: the gate reads the cases the report records, never when it was produced. Regenerate it in your CI and compare: https://github.com/stranxik/runward/blob/main/docs/recipes/junit-freshness-in-ci.md`)}`);
      }
      // ADR-0066 decision 4 asked every later check to disclose a BLIND ratification; the terminal
      // did not. ADR-0080 closes that, with or without the regulated tier.
      if (verdict.ratification.blind > 0) {
        log(`  ${c.warning("◑")} ${c.white(`${verdict.ratification.blind} row(s) ratified BLIND`)} ${c.darkGray("— without displayed evidence, recorded as such (runward ADR-0066)")}`);
      }
      // ADR-0082: rows an agent ratified under its own name are disclosed apart, with who and for
      // whom, so a reader never has to infer which rows a person answered.
      if (verdict.ratification.agent) {
        const who = (verdict.ratification.agents ?? []).map((a) => `${a.agent} for ${a.for} (${a.rows})`).join(", ");
        log(`  ${c.warning("◑")} ${c.white(`${verdict.ratification.agent} row(s) ratified by an agent`)} ${c.darkGray(`— ${who}; declared names, not proof of who ran it (runward ADR-0082)`)}`);
      }
      // ADR-0088 decision 4: rows ratified as agent (single accountable), with its exact sentences.
      if (verdict.ratification.singleAccountable) {
        const sa = verdict.ratification.singleAccountable;
        log(`  ${c.warning("◑")} ${c.white(`${sa.rows} row(s) ratified as agent (single accountable)`)} ${c.darkGray(`— ${sa.disclosure.join("; ")} (runward ADR-0088)`)}`);
      }
      // RWD-2026-0166: a row rewritten after its ratification is no longer counted as ratified, on
      // every mission. Under the regulated tier the list below already names it as a gap (cause
      // `changed`); outside it, this line is the disclosure, and the exit code does not move.
      if (verdict.ratification.changed && !verdict.regulated.on) {
        const ch = verdict.ratification.changedRows ?? [];
        log(`  ${c.warning("◑")} ${c.white(`${verdict.ratification.changed} row(s) changed since their ratification; re-ratify with \`runward ratify --decided\``)} ${c.darkGray("— their content no longer matches the digest the ratification bound, so they are not counted as ratified (reported, not counted against the verdict)")}`);
        for (const x of ch.slice(0, 5)) log(`      ${c.darkGray(`${x.rule} (${x.deliverable})`)}`);
        if (ch.length > 5) log(`      ${c.darkGray(`… and ${ch.length - 5} more — \`runward check --strict --json\` lists them all.`)}`);
      }
      // ADR-0080, part 1: under the regulated tier the untraced disclosure below becomes a count.
      if (verdict.regulated.on) {
        const u = verdict.regulated.unbound;
        if (u.length > 0) {
          // The heading says the cause once when every row shares it; each line then names the row
          // and its deliverable, not "decided, never ratified" a fifth time (RWD-2026-0159).
          const oneCause = u.every((x) => x.cause === "no-trace");
          log(`  ${c.error("✗")} ${c.white(oneCause ? `${u.length} decided row(s) not ratified` : `${u.length} decided row(s) not ratified in a way that counts here`)} ${c.darkGray("— counted against the verdict (regulated tier):")}`);
          for (const x of u.slice(0, 5)) log(`      ${c.darkGray(oneCause ? `${x.rule} (${x.deliverable})` : `${x.rule} — ${UNBOUND_CAUSE_TEXT[x.cause]} (${x.deliverable})`)}`);
          if (u.length > 5) log(`      ${c.darkGray(`… and ${u.length - 5} more — \`runward check --strict --json\` lists them all.`)}`);
        } else {
          log(`  ${c.success("✓")} ${c.darkGray("every decided row carries a ratification made on its current content (regulated tier) — a record, not proof of who ratified")}`);
        }
        log(`  ${c.darkGray("◌ forge approval (the pull-request review on GitHub or GitLab): not verified by this command; your CI checks it (runward ADR-0080, part 2)")}`);
      } else if (verdict.ratification.untraced > 0) {
        // Said to whoever reads it, person or agent (RWD-2026-0159): the old wording assumed a
        // person had decided, told an agent nothing it could do, and ended on a bare ADR number.
        log(`  ${c.warning("◑")} ${c.darkGray(`${verdict.ratification.untraced} decided row(s) carry no ratification trace — reported, not counted: expected when the person accountable decided them directly; \`runward ratify --decided\` records a ratification against the displayed evidence`)}`);
      }
      // ADR-0067 (W3): the gate reads the workflow contracts. A broken promise is never a
      // silence — every break is surfaced here; it COUNTS against the verdict only under the
      // mission's hardening opt-in (the scaffold-lock `structureContract` flag, same switch as
      // the deliverable structure: one opt-in, one posture).
      {
        const wc = verdict.workflowContract;
        const breaks = wc.malformed.length + wc.joinBreaks.length + wc.unmetRequires.length;
        if (breaks > 0) {
          const tone = wc.gating ? c.error("✗") : c.warning("◑");
          const posture = wc.gating ? "counted against the verdict (mission opt-in)" : "disclosed, not counted — the mission has not opted into contract hardening";
          log(`  ${tone} ${c.white(`${breaks} workflow-contract break(s)`)} ${c.darkGray(`— ${posture} (runward ADR-0067):`)}`);
          for (const m of wc.malformed.slice(0, 5)) log(`      ${c.darkGray(`malformed · ${m}`)}`);
          for (const j of wc.joinBreaks.slice(0, 5)) log(`      ${c.darkGray(`join · ${j}`)}`);
          for (const u of wc.unmetRequires.slice(0, 5)) log(`      ${c.darkGray(`requires · ${u}`)}`);
          if (breaks > 15) log(`      ${c.darkGray(`… \`runward check --strict --json\` lists them all.`)}`);
        }
      }
      if (ev.prose > 0) {
        log(`  ${c.warning("!")} ${c.white(String(ev.prose))} ${c.darkGray("row(s) are prose: accepted on your judgment, never verified (runward ADR-0004)")}`);
        for (const r of ev.proseRows.slice(0, 5)) log(`      ${c.darkGray(`${r.deliverable} · ${r.rule}`)}`);
        if (ev.proseRows.length > 5) log(`      ${c.darkGray(`… and ${ev.proseRows.length - 5} more`)}`);
        log(`  ${c.darkGray("Prose is legitimate where nothing can be pointed at. Everywhere else, a typed pointer turns a sentence into something CI re-opens on every push:")} ${c.primary("file:PATH[:LINE][#SYMBOL]")}${c.darkGray(", ")}${c.primary("test:PATH[::NAME]")}${c.darkGray(", ")}${c.primary("adr:NNNN")}${c.darkGray(".")}`);
      }
    }
    // Under --freeze the old seal is being replaced, not verified — otherwise a changed
    // sealed file would make re-sealing impossible (the seal violation reddens the gate
    // that freeze requires green). Everything else must still be green to seal.
    const seal = verdict.seal;
    if (!seal.present) {
      // An absent seal used to print NOTHING, and silence is the one thing this section must not
      // do. Measured on 2026-08-21 against 0.36.0: seal a mission, tamper with a sealed evidence
      // file, and the gate exits 1 — delete `runward/evidence-lock.json` and the SAME tampered tree
      // exits 0, with no line anywhere saying a seal used to be there. A reader could not tell
      // "never sealed" from "seal removed".
      //
      // This does not change the verdict, and deliberately so. Sealing is opt-in, so an absent lock
      // is the honest default for most missions and must not redden them. The verdict-level fix
      // would need an in-repository marker saying "this mission seals", and `scaffold-lock.ts`
      // already records why that buys nothing: the lock is not the authority, it lives in the
      // audited repository, and anyone deliberate re-signs it in the same commit while honest teams
      // pay a red gate. Against a deliberate actor with commit rights the trust anchor is the
      // reviewed commit (ADR-0021), where deleting this file is a visible diff. What the gate owes
      // is to stop being silent about which regime it is in.
      log(section("Evidence seal (--strict)"));
      log(`  ${c.darkGray("no evidence seal — sealing is opt-in; `runward check --freeze` writes one. Nothing here is verified against a previous state.")}`);
    } else {
      log(section("Evidence seal (--strict)"));
      if (seal.violations.length === 0) {
        // `sealedAt` is DECLARED, not observed. The lock is a JSON file in the audited repository and
        // nothing signs it: editing the date by hand yields "sealed 1999-12-31" with exit 0, verified
        // 2026-08-08. `RUNWARD_NOW` reaches it too, but that is a detail — the date is unverifiable by
        // construction, and hardening the env var would be theatre. What the seal proves is that the
        // cited files still hash to what they hashed WHEN it was written; the "when" is the operator's
        // word. Saying so where the date is printed is the only honest fix available.
        log(`  ${status.success(`seal intact — ${seal.count} evidence file(s)`)}${c.darkGray(`, sealed ${seal.sealedAt ?? "?"} (date declared by the mission, not observed by the gate)`)}`);
      } else {
        for (const v of seal.violations) {
          // "(seal)" is the payload's placeholder rule id (kept there, ADR-0030), not a name to read.
          log(v.rule === "(seal)" ? `  ${c.error("✗")} ${c.white(v.problem)}` : `  ${c.error("✗")} ${c.white(v.rule)}${c.darkGray(" — " + v.problem)}`);
        }
      }
    }
    const unratified = verdict.unratified;
    if (unratified.length > 0) {
      log(section("Reconstruction lifecycle (--strict)"));
      for (const u of unratified) {
        log(`  ${c.error("✗")} ${c.white(u.file)}${c.darkGray(" — " + u.reason)}`);
      }
      log("  " + c.darkGray("ratify each: write the real why + a re-evaluation trigger and set Status: accepted (rename DRAFT→ADR), or set Status: rejected and keep the file (a deleted DRAFT is re-proposed by the next --mine). A hypothesis is not a decision."));
    }
    // ADR-0131: a decision that declares what it delivers must deliver it, or the run names the promise.
    if (verdict.declaredDeliverables.length > 0) {
      log(section("Declared deliverables (--strict, runward ADR-0131)"));
      for (const v of verdict.declaredDeliverables) {
        log(`  ${c.error("✗")} ${c.white(v.id)}${c.darkGray(" — " + v.problem)}`);
      }
    }
    // ADR-0118: the delivered code read against what the mission declares, only under its pinned policy.
    if (verdict.analysis) {
      log(section("Delivered code (--strict, built-in analyzers)"));
      for (const line of analysisLines(verdict.analysis)) log(line);
    }
    // ADR-0119 and ADR-0120 decision 6: each applied row at its level of proof, and the run Statements
    // read beside the cited reports, only when the run requires `re-derived` or `attested`.
    if (verdict.levels) {
      log(section("Level of proof (--strict, runward ADR-0119)"));
      for (const line of levelsLines(verdict.levels)) log(line);
    } else if (!machine) {
      // ADR-0119 decision 4: every strict run prints the level the tree meets and what the next level
      // would refuse. Read for the terminal only: a run that does not ask for an upper level keeps its
      // payload, its renderings and its exit code byte for byte.
      const top = levelsReading(mission, {
        required: "attested", source: "default", mechanical: verdict.breakdown.typed > 0, proseRows: verdict.breakdown.proseRows, analysis: verdict.analysis,
        inHorizon: withinHorizon(verdict.horizon?.index ?? null),
      });
      for (const line of levelMetLines(top, verdict.breakdown.typed)) log(line);
    }
    if (checked > 0 && strictGaps === 0) {
      // The two proofs, made legible together: this gate is the DOCUMENTARY proof (decisions traced);
      // the BEHAVIORAL proof is the operator's test suite. runward reads the pointer, never runs the code.
      log(section("Behavioral proof (advisory, above the gate)"));
      log("  " + c.darkGray("this gate is the documentary proof: the decisions are traced. runward did not run your code — it is not a runtime. The behavioral proof is your test suite."));
      const bp = behavioralProof(mission, root);
      if (!bp.declared) {
        log("  " + c.darkGray("no behavioral proof declared — add `Behavioral proof: <command>` to runward/floor.md §2 (and optionally `Proof artifact: <path>`)."));
      } else {
        if (bp.command) log(`  ${c.darkGray("prove behavior with:")} ${c.white(bp.command)}`);
        if (bp.artifact) {
          if (!bp.present) log(`  ${c.warning("◑")} ${c.darkGray("proof artifact")} ${c.white(bp.artifact)} ${c.warning("missing — run the command to produce it")}`);
          else {
            // RWD-2026-0175: a freshness that could not be computed is said, never dropped; the
            // date is the file's mtime in UTC and says so (it read a day early east of Greenwich).
            const fresh = bp.fresh === undefined
              ? c.darkGray(` · freshness not computed (${bp.freshnessNotComputed ?? "no source root found"})`)
              : bp.fresh ? c.success(` · fresh (newer than the sources under ${bp.sourceRoot}/)`) : c.warning(` · stale (older than the sources under ${bp.sourceRoot}/ — re-run)`);
            log(`  ${c.success("✓")} ${c.darkGray("proof artifact")} ${c.white(bp.artifact)} ${c.darkGray(`(modified ${bp.date} UTC)`)}${fresh}`);
          }
        }
        log("  " + c.darkGray("advisory — runward reports presence and freshness, never runs or reads the result. You cross on both proofs."));
      }
      log(section("Semantic check (advisory, above the gate)"));
      // RWD-2026-0103: this advice named runward/workflows/verify.md unconditionally, and the
      // measured mission (this repository's own) holds no workflows/ directory — the gate sent
      // the operator to a file that did not exist. The contract knows where the procedure lives
      // (mission copy or package copy); the advice now says which, instead of assuming.
      const verifyLives = existsSync(join(mission, "workflows", "verify.md"))
        ? "runward/workflows/verify.md"
        : "shipped with the package — `runward update` lays runward/workflows/ down in this mission";
      log("  " + c.darkGray(`the gate proved every CRITICAL/HIGH rule was traced — not that the code applies it. Before you cross, run the verify workflow (${verifyLives}): an adversarial cite-vs-apply pass, ideally on a different model. Advisory, agent-executed, never blocks the gate (runward ADR-0007).`));
      const vfPath = verifyFindingsPath(mission);
      const vf = verifyFindings(mission);
      if (!vf.present) {
        log("  " + c.darkGray(`no verify findings recorded yet — the workflow writes them to runward/${vfPath} (the path its contract declares), with \`Manifests digest: ${manifestsDigest(mission)}\` in its header so its freshness is read from content.`));
      } else {
        // RWD-2026-0176: the basis is named. A recorded manifests digest is read as content (a bare
        // `touch` moves nothing); without one, the surfaced mtime stays the reading (ADR-0067).
        const freshness = vf.basis === "digest"
          ? vf.fresh ? c.success(" · fresh (the manifests digest it records matches)") : c.warning(" · stale (the manifests changed since the digest it records — re-run the verify workflow)")
          : vf.fresh ? c.success(" · fresh by modification time") : c.warning(" · stale by modification time (a gated manifest changed since — re-run the verify workflow)");
        log(`  ${c.success("✓")} ${c.darkGray("verify findings")} ${c.white(`runward/${vfPath}`)} ${c.darkGray(`(modified ${vf.date} UTC)`)}${freshness}`);
        if (vf.basis !== "digest") log("  " + c.darkGray(`modification time is not content: a touch makes it fresh. Record \`Manifests digest: ${manifestsDigest(mission)}\` in the findings header and freshness is read from the manifests instead.`));
        log("  " + c.darkGray("advisory — runward reports presence and freshness, never reads a verdict. The findings inform your crossing; they never gate it."));
      }
    }
  }

  // ONE computation for these lines and the payload's `coverage` (RWD-2026-0150).
  const coverage = opts.coverage ? coverageSummary(report, decisionCoverage(mission)) : undefined;
  if (coverage) {
    log(section("Documentation coverage (advisory)"));
    log(`  ${c.primaryBold("Deliverables")}  ${c.white(`${coverage.deliverables.filled}/${coverage.deliverables.total} filled`)}`);
    const dc = coverage.decisions;
    log(`  ${c.primaryBold("Decisions")}     ${c.white(`${dc.ratified}/${dc.total} ratified`)}${dc.toRatify.length ? c.warning(`  (${dc.toRatify.length} to ratify)`) : ""}`);
    for (const u of dc.toRatify) log(`     ${c.warning("◑")} ${c.white(u.file)}${c.darkGray(" — " + u.reason)}`);
    log("  " + c.darkGray("advisory — a ratio of what is documented and ratified, not a claim of completeness. Does not affect the verdict."));
  }

  // ADR-0088 decisions 1 and 5: a mission with a delegation charter says, on every run, what the
  // charter is worth — the stage banner, at the character — and under --strict the gaps it names.
  // No charter, no section: nothing changes for a mission that has none.
  if (verdict.delegation) {
    const d = verdict.delegation;
    log(section("Delegation charter"));
    for (const line of d.banner) log(`  ${c.warning("◑")} ${c.white(line)}`);
    log(`  ${c.darkGray(`${d.file} · stage ${d.stage ?? "?"} · accountable ${d.accountable ?? "(undeclared)"} · delegates ${d.delegates.length ? d.delegates.join(", ") : "(none)"} · effective ${d.effective ?? "?"} → expires ${d.expires ?? "?"} (dates declared; this gate reads no clock, \`runward doctor\` does)`)}`);
    // ADR-0088 decisions 6 and 7: the sample, read from the ledger's content alone.
    const sm = d.sample;
    if (sm.notice) log(`  ${c.warning("◑")} ${c.white(sm.notice)} ${c.darkGray(`— ${sm.missed} period(s) ended with no sample that counts, read against ${sm.latest}, the latest date the tree declares (no clock); \`runward sample\` prepares the next one`)}`);
    for (const line of sm.banner) log(`  ${c.warning("◑")} ${c.white(line)}`);
    if (sm.present) {
      const last = [...sm.samples].reverse().find((x) => x.status !== "superseded");
      log(`  ${c.darkGray(`${sm.file} · ${sm.samples.length} period(s) · covered until ${sm.coveredUntil ?? "?"}${last ? ` · last: period ending ${last.end}, ${last.status}${last.items ? `, ${last.items} item(s), ${last.caught}/${last.seeds} seed(s) caught, ${last.rejected} rejected` : ""}` : ""}`)}`);
    }
    if (d.gaps === undefined) {
      log(`  ${c.darkGray("◌ the charter's gaps are read under --strict")}`);
    } else if (d.gaps.length === 0) {
      log(`  ${c.success("✓")} ${c.darkGray("the charter parses, delegates no class it may not, and covers every agent ratification in force — a reading of declarations, not a proof")}`);
    } else {
      log(`  ${c.error("✗")} ${c.white(`${d.gaps.length} delegation-charter gap(s)`)} ${c.darkGray("— counted against the verdict (runward ADR-0088):")}`);
      for (const g of d.gaps.slice(0, 8)) log(`      ${c.darkGray(`${g.kind} · ${g.rule ? `${g.rule} — ` : ""}${g.problem}${g.deliverable ? ` (${g.deliverable})` : ""}`)}`);
      if (d.gaps.length > 8) log(`      ${c.darkGray(`… and ${d.gaps.length - 8} more — \`runward check --strict --json\` lists them all.`)}`);
    }
  }

  if (opts.hooks && hooksCfg) renderHooks("after", runHooks(hooksCfg, "after", root, { quietStdout: !!opts.json }));

  // Same arithmetic as computeVerdict, from the same function: the `after` hooks land after the
  // reading, so the count is only final here. There is no second definition of "clean".
  const { clean } = verdictFrom(gaps, strictGaps, hookFailed);
  // ADR-0114: the level is answered beside the gaps, by the function every surface reads.
  const outcome = verdictOutcome(clean, verdict.require);
  const levelNotMet = outcome.exitCode === LEVEL_NOT_MET_EXIT;

  // ADR-0089: the witness of this verdict, assembled from the verdict object rendered above and the
  // exit code below — never a second computation. Written whole (a temporary file renamed into
  // place), so a reader never finds half a witness; its notice goes to stderr, so stdout is the
  // same document with or without it. `--freeze` is refused beside it (optionFault), so the exit
  // code here is the run's.
  if (witnessOut !== null) {
    const hookFailures = [
      ...(hooksCfg?.state === "invalid" ? ["runward/hooks.json is malformed, no hook ran"] : []),
      ...hooksFailedList.map((h) => `${h.phase}: ${h.command}`),
    ];
    const text = renderWitness(buildWitness(mission, verdict, {
      version: VERSION, through: verdict.through, hooks: !!opts.hooks, hookFailures, exitCode: clean ? 0 : 1,
    }));
    if (process.env.RUNWARD_DRY_RUN === "1") {
      console.error(`--dry-run: the witness was not written (${Buffer.byteLength(text)} bytes would go to ${opts.witness}).`);
    } else {
      const tmp = `${witnessOut}.${process.pid}.tmp`;
      try {
        writeFileSync(tmp, text);
        renameSync(tmp, witnessOut);
      } catch (e) {
        // A cleanup that throws too (the name the write refused is refused here again) must not
        // turn exit 2 into an uncaught exit 1, which would read as a red gate.
        try { rmSync(tmp, { force: true }); } catch { /* nothing was created */ }
        const msg = `--witness ${opts.witness} could not be written (${(e as NodeJS.ErrnoException).code ?? "unknown"}): nothing was written.`;
        console.error(status.error(msg));
        if (opts.json && !opts.sarif && !opts.vsa && !opts.attest) emitJson(errorPayload(VERSION, "usage", msg));
        process.exit(2);
      }
      console.error(`witness written: ${opts.witness} (${Buffer.byteLength(text)} bytes, ${WITNESS_SCHEMA})`);
    }
  }

  // ADR-0102 E: a cited JUnit report whose root records failures or errors outside the cases the
  // pointers cite. The gate judges a report by the cases it cites (ADR-0056), so the verdict is
  // right to read it green; what it never said is that the rest of the report is red, and such a
  // report was sealed, then drifted when CI regenerated it without the flaky failure
  // (RWD-2026-0182). ADVISORY: printed on every run, counted nowhere, never an exit code. A report
  // whose cited case is itself red is not listed here: the gate already refused that row.
  const junitNotGreen = citedJUnitNotGreen(mission);
  const junitAdvisory = junitNotGreen.filter((j) => j.citedCasesGreen);
  if (junitAdvisory.length) {
    log(section("Cited test reports"));
    for (const j of junitAdvisory) {
      log(`  ${c.warning("advisory")} ${c.white(j.report)} — the report is not green, even though the cited cases are: it records ${j.failures} failure(s) or error(s) outside the cases cited (ADR-0102). ${c.darkGray("(advisory — never gates; `runward check --freeze` refuses to seal it)")}`);
    }
  }

  log(section("Summary"));
  // What this line measures is the deliverables; under a red verdict it says so (RWD-2026-0131).
  const gateLabel = currentGateLabel(report, clean, redPhases(verdict), levelNotMet, verdict.require?.level ?? null);
  log(`  ${c.primaryBold("Current gate")}  ${c.white(gateLabel)}`);
  log(`  ${c.primaryBold("ADRs")}          ${c.white(String(report.adrCount))}${report.adrCount === 0 ? c.warning("  — no structural decision locked yet") : ""}${report.adrSetAside.length > 0 ? c.darkGray(`  (${report.adrSetAside.length} set aside, not counted)`) : ""}`);
  if (levelNotMet && verdict.levels && verdict.breakdown.typed > 0) {
    // ADR-0119: above `mechanical`, the rows below the level are named in their section, with what
    // holds each there; the summary says which level was required and that no gap stands.
    log("\n" + status.warning(levelNotMetSummary(verdict.levels, LEVEL_NOT_MET_EXIT)));
    process.exitCode = LEVEL_NOT_MET_EXIT;
  } else if (levelNotMet) {
    // ADR-0114: neither a gap (1) nor a verified pass (0). The line says which level was required,
    // what the gate verified, and the two ways out.
    log("\n" + status.warning(`No gap, and nothing was verified mechanically: no applied row carries a pointer the gate opened and checked, and this run requires \`${verdict.require?.level}\` (exit ${LEVEL_NOT_MET_EXIT}, runward ADR-0114). Point a row at the code, test or report that applies its rule, or accept a green that rests on judgment alone with \`--require traced\`.`));
    process.exitCode = LEVEL_NOT_MET_EXIT;
  } else if (clean && verdict.horizon) {
    log("\n" + status.success(`In good standing through ${verdict.through}. ${verdict.horizon.deferred.length} later deliverable(s) remain — a construction checkpoint, not a completion verdict. Release stays behind the full \`runward check --strict\`.`));
  } else if (clean) {
    log("\n" + status.success("All expected deliverables are filled. Cross gates on evidence, not on paperwork."));
    // ADR-0114: a traced green asked for by name is still said, in the summary as above.
    if (opts.strict && verdict.breakdown.rows > 0 && verdict.breakdown.typed === 0) {
      log(status.warning(`Nothing was verified mechanically: this green rests on judgment alone, accepted because this run requires \`${verdict.require?.level}\` (runward ADR-0114).`));
    }
  } else {
    // NAME WHAT FAILED. `strictGaps` was rendered as "N floor rule-conformance gap(s)" whatever it
    // counted, so a broken seal printed a rule-conformance gap in a phase that has none — measured
    // 2026-08-26 — and the Next line below sent the operator to fill a deliverable when all of them
    // were filled and none was named. A summary that misnames the failure is worse than no summary:
    // it spends the operator's time on the wrong file.
    const b = verdict.strictBreakdown;
    // One naming arithmetic, shared with gate-hook's refusal (verdictSummaryParts) — hooks are
    // this command's own flag, so their part is appended here, where hookFailed lives.
    const parts = verdictSummaryParts(verdict);
    // A malformed hooks.json is one counted failure, but it is not "1 hook failed": no hook ran.
    if (hooksCfg?.state === "invalid") parts.push("runward/hooks.json is malformed, no hook ran");
    else if (hookFailed) parts.push(`${hookFailed} hook(s) failed`);
    // The trailing clause is about deliverables and rules, so it only belongs when one of those is
    // what failed. Printed under a seal drift it explained a rule nobody broke.
    const clause = gaps || b.conformance
      ? " No phase closes without its artifact — and, under --strict, without its CRITICAL/HIGH rules accounted for."
      : "";
    log("\n" + status.warning(`${parts.join(" · ")}.${clause}`));
    process.exitCode = 1;
  }

  if (opts.freeze) {
    log(section("Evidence seal — freeze (ADR-0021)"));
    if (gaps || strictGaps || hookFailed) {
      log("  " + status.error("refusing to seal a red gate — a seal is taken on a complete crossing, not on a hope. Close the gaps above, then re-run `runward check --freeze`."));
    } else if (levelNotMet && verdict.levels && verdict.breakdown.typed > 0) {
      // ADR-0119 decision 3: `--freeze` refuses to seal a run below the level it requires.
      log("  " + status.error(`refusing to seal: the level of proof this run requires (\`${verdict.levels.required}\`) is not met (exit ${LEVEL_NOT_MET_EXIT}, runward ADR-0119). Nothing was written.`));
    } else if (levelNotMet) {
      // ADR-0114: a run that exits 5 is not a crossing either. Nothing is written; the exit stays 5.
      log("  " + status.error(`refusing to seal: nothing was verified mechanically and this run requires \`${verdict.require?.level}\` (exit ${LEVEL_NOT_MET_EXIT}, runward ADR-0114). Nothing was written.`));
    } else if (junitNotGreen.length) {
      // ADR-0102 D: the gate is green, but a JUnit report it cites says tests failed. Sealing it
      // froze a report that is not a crossing, and the next CI run, regenerating it without the
      // flaky failure, broke the seal for a defect unrelated to the change (RWD-2026-0182).
      // Nothing is written; exit 1, as for every other refused seal.
      log("  " + status.error(`refusing to seal: ${junitNotGreen.length} JUnit report(s) cited by a \`test:\` pointer record failures or errors — a seal is taken on a complete crossing; a report that says tests failed is not one (ADR-0102). Nothing was written.`));
      for (const j of junitNotGreen) {
        log(`  ${c.error("✗")} ${c.white(j.report)} — ${j.failures} failure(s) or error(s) at its root${j.citedCasesGreen ? ", even though the cited cases are green" : ""}`);
      }
      log("  " + c.darkGray("Re-run the suite until the report records no failure and no error (skipped cases do not block), commit it, then re-run `runward check --freeze`."));
      process.exitCode = 1;
    } else {
      const sealedAt = generationDate();
      const seal = collectEvidenceSeal(mission);
      const content = renderEvidenceSeal(seal, sealedAt);
      const count = Object.keys(seal.files).length;
      const projected = Object.keys(seal.hashKinds).length;
      // Sealing nothing produced `✓ sealed 0 evidence file(s)` and then `✓ seal intact — 0 file(s)`
      // on every later run: rendered identically to a real seal, one number apart. A seal over an
      // empty set freezes nothing and reads like a seal, which is the worst pair.
      if (count === 0) {
        log("  " + status.error("refusing to seal zero files — nothing in this mission resolves to evidence, so there is nothing to freeze. A seal over an empty set reads like proof and is not."));
        process.exitCode = 1;
      } else if (process.env.RUNWARD_DRY_RUN === "1") {
        log("  " + c.darkGray(`dry-run — would seal ${count} evidence file(s) into runward/${EVIDENCE_LOCK}`));
      } else {
        writeFileSync(join(mission, EVIDENCE_LOCK), content);
        // The machine payload is built from a verdict computed BEFORE this write, so `--freeze --json`
        // reported `seal: {present: false, count: 0}` on the very pass that sealed — and the archived
        // attestation recorded the mission as unsealed. Measured 2026-08-26: the same run printed
        // `no evidence seal` and, seven lines below, `✓ sealed 29 evidence file(s)`. It under-declares
        // rather than over-declares, so it fabricates no green — but a CI branching on that field
        // concludes no seal exists immediately after creating one. Re-read the state we just wrote.
        verdict.seal = verifyEvidenceLock(mission);
        log(`  ${status.success(`sealed ${count} evidence file(s) into runward/${EVIDENCE_LOCK} — commit it`)}`);
        // ADR-0102 B: say what "sealed" means for a JUnit report, and name any report that could
        // not be read whole and was therefore sealed by its bytes (never a silent fallback).
        if (projected > 0) log("  " + c.darkGray(`${projected} JUnit report(s) sealed by their cases and verdicts (${Object.values(seal.hashKinds)[0]}): timings, host names and console output are not sealed (ADR-0102).`));
        for (const f of seal.bytesFallbacks) log(`  ${c.warning("note")} ${c.white(f.path)} — ${f.because} (ADR-0102).`);
        log("  " + c.darkGray("a sealed file that later changes or disappears fails `check --strict` until you re-verify and re-seal."));
      }
    }
  }

  // ADR-0057: an ADVISORY corpus-pin drift — reported here, never a gap above. It cannot change the
  // verdict (both stamps live in the audited repo, re-signable together); it names the honest mistake
  // of bumping the pin without re-vendoring, so the operator re-runs `update --corpus`.
  const drift = corpusDrift(mission, rulesDir(mission));
  if (drift) {
    log(section("Corpus pin"));
    log(`  ${c.warning("advisory")} runward/rules holds ${c.white(`${drift.onDisk.name} v${drift.onDisk.version}`)} but the pin is ${c.white(`v${drift.pinned.version}`)} — re-vendor with ${c.primary("runward update --corpus <path>")} and apply migrations. ${c.darkGray("(advisory — never gates)")}`);
  }

  // Transmission surface: name the next gesture, so the operating agent can hand the human a decision.
  // ONE implementation (nextStep) for this line and the payload's `next` (RWD-2026-0145).
  const next = nextStep({ gaps, strictGaps, hookFailed, breakdown: verdict.strictBreakdown, levelNotMet, level: verdict.require?.level ?? null }, opts);
  // WHY RED, AT THE END. Measured 2026-10-13 on the renaming demo: the two ✗ lines that made the
  // gate red sat at lines 40 and 41 of 78, above the disclosures, the seal note and the summary; the
  // reader at the bottom of the screen saw a count and had to scroll back for the reason. The lines
  // that turned it red are repeated here, one each, right above the next command. Rendered from the
  // same verdict, never re-decided; the human render only (every machine mode is unchanged).
  if (!clean) {
    const why: string[] = [];
    const deferred = new Set((verdict.horizon?.deferred ?? []).map((r) => r.relPath));
    for (const d of verdict.deliverables) {
      if (d.state !== "filled" && !deferred.has(d.relPath)) why.push(`${d.phase} · ${d.artifact} (runward/${d.relPath}) — ${d.state === "missing" ? "file missing" : d.state === "untouched" ? (d.relPath === "adr" && report.adrSetAside.length > 0 ? `no ADR counted, ${report.adrSetAside.length} set aside` : "raw template") : "not filled yet"}`);
    }
    for (const g of verdict.gated) {
      if (g.skipped) continue;
      for (const viol of g.violations) why.push(`${g.label} · ${viol.rule} — ${viol.problem}`);
    }
    if (verdict.seal.present) for (const v of verdict.seal.violations) why.push(`evidence seal · ${v.rule} — ${v.problem}`);
    for (const u of verdict.unratified) why.push(`runward/adr/${u.file} — ${u.reason}`);
    for (const v of verdict.declaredDeliverables) why.push(`${v.id} — ${v.problem}`);
    for (const u of verdict.regulated.unbound) why.push(`${u.deliverable} · ${u.rule} — decided, no ratification bound to its content (regulated tier)`);
    for (const g of verdict.delegation?.gaps ?? []) why.push(`delegation charter — ${g.problem}`);
    for (const f of verdict.analysis?.findings ?? []) why.push(`${f.path}${f.line ? `:${f.line}` : ""} — ${f.message} (${f.family})`);
    // The corpus and the workflow contracts are named by kind in their own sections above; they are
    // repeated by kind, so no cause the summary counts is left out of this block.
    const b = verdict.strictBreakdown;
    const others = verdictSummaryParts({ ...verdict, gaps: 0, strictBreakdown: { ...b, conformance: 0, proposed: 0, seal: 0, unratified: 0, unboundRows: 0, charter: 0, analysis: 0, declaredDeliverables: 0 } });
    for (const part of others) why.push(`${part} (named above)`);
    for (const h of hooksFailedList) why.push(`hook (${h.phase}) failed: ${h.command}`);
    if (hooksCfg?.state === "invalid") why.push("runward/hooks.json is malformed, no hook ran");
    const SHOWN = 10;
    log(section("Why red"));
    for (const line of why.slice(0, SHOWN)) log(`  ${c.error("✗")} ${c.white(line)}`);
    if (why.length > SHOWN) log(`  ${c.darkGray(`… and ${why.length - SHOWN} more above (\`${rerunCommand(opts)} --json\` lists every one).`)}`);
  }
  log(section("Next"));
  log(`  ${next.segments.map((x) => x.tone === "command" ? c.primary(x.text) : x.tone === "muted" ? c.darkGray(x.text) : x.text).join("")}`);
  log();

  // ── Machine contract (ADR-0030) ──────────────────────────────────────
  // One deterministic JSON object; the exit code (set above) stays the primary signal.
  if (machine || renderingOut.length > 0) {
    // ADR-0030's contract is built in check-contract.ts, not here: it is what a CI or an agent
    // branches on, and it could not be asserted without spawning the CLI (ADR-0047, finished
    // 2026-08-24). Every emission of check names the mission by the name it declares (ADR-0109), the
    // --json payload included since RWD-2026-0199: the checkout's absolute path is in none of them, so
    // a payload copied off the machine (a CI artifact, a log, an upload to a fleet) names no account.
    const payload = { ...machinePayload(verdict, {
      version: VERSION,
      missionRoot: root,
      currentGate: gateLabel,
      adrCount: report.adrCount,
      adrSetAside: report.adrSetAside,
      clean,
      strict: !!opts.strict,
      gaps,
      strictGaps,
      hookFailed,
      hooks: hooksCfg ? {
        config: hooksCfg.state,
        problem: hooksCfg.state === "invalid" ? hooksCfg.problem : null,
        failed: hooksFailedList,
      } : undefined,
      deliverables: deliverablesData,
      conformance: conformanceData,
      corpusPin: corpusStamp(rulesDir(mission)),
      corpusDrift: drift,
      gateNonScope: GATE_NON_SCOPE,
      next: nextPayload(next),
      coverage,
      junitNotGreen,
    }), mission: declaredMissionName(mission) };
    // ADR-0096: the Code Quality and JUnit renderings, spelled from the list the SARIF log is spelled
    // from, after the verdict and before stdout. Written whole (temporary file renamed into place);
    // a failed write is exit 2, the question could not be asked, and never a change of verdict.
    if (renderingOut.length) {
      const findings = verdictFindings(mission, verdict, hookFailed);
      const exitCode: 0 | 1 | typeof LEVEL_NOT_MET_EXIT = process.exitCode === 1 ? 1 : process.exitCode === LEVEL_NOT_MET_EXIT ? LEVEL_NOT_MET_EXIT : 0;
      for (const r of renderingOut) {
        const text = r.flag === "--codequality"
          ? renderCodeQuality(buildCodeQuality(findings))
          : buildJUnit(findings, { version: VERSION, payloadDigest: payloadDigest(payload), strict: !!opts.strict, exitCode, through: verdict.through ?? null, requiredLevel: verdict.require?.level ?? null });
        writeRendering(r.flag, r.shown, r.abs, text, !!(opts.json && !opts.sarif && !opts.vsa && !opts.attest));
      }
    }
    if (!machine) return;
    if (opts.vsa) {
      // The one runward emission that is not byte-idempotent unless the operator owns the clock:
      // SOURCE_DATE_EPOCH (the reproducible-builds convention) keeps it identical, otherwise the
      // wall clock is used. The VERDICT is unaffected — the timestamp is in the envelope, never in
      // what was verified.
      const epoch = process.env.SOURCE_DATE_EPOCH;
      const secs = epoch !== undefined && /^\d+$/.test(epoch) ? Number(epoch) : null;
      const timeVerified = new Date(secs !== null ? secs * 1000 : Date.now()).toISOString().replace(/\.\d{3}Z$/, "Z");
      const statement = buildVsaStatement(root, mission, {
        // ADR-0114: PASSED only on exit 0; a level not met is not a pass.
        resourceUri: opts.resourceUri!, passed: outcome.exitCode === 0, strict: !!opts.strict,
        timeVerified, through: verdict.through ?? null,
        // ADR-0119 decision 6: the level met, only when the run read the levels.
        proofLevel: levelMetOf(verdict.levels),
      });
      process.stdout.write(JSON.stringify(statement, null, 2) + "\n");
    } else if (opts.sarif) {
      // ADR-0056 emission half. Deterministic, and independent of --strict: without it the log
      // carries the deliverable gaps, with it the rule violations too — the same asymmetry the
      // human output has, so the two never disagree.
      process.stdout.write(JSON.stringify(buildSarif(mission, verdict, hookFailed), null, 2) + "\n");
    } else if (opts.attest) {
      // ADR-0055 layer 1: wrap the verdict in an UNSIGNED in-toto Statement. The predicate is the
      // same payload, which names the mission by what it DECLARES (its contract's title, ADR-0109), so
      // the attestation is portable and the same tree gives the same bytes whatever the checkout folder
      // is called (it was the folder's basename until 2026-10-28: RWD-2026-0186); the subject digest
      // binds it to the mission state, runward/ and the evidence the manifests cite, and nothing else
      // (RWD-2026-0193). No signature field: signing is the operator's opt-in step under their own
      // key (layer 5).
      //
      // ADR-0113: the Next line it carries is the bare command's (`attestedQuestion`), never the `-p`
      // this invocation typed, so it re-derives and one tree gives one attestation however the command
      // was written; `verify` re-derives every field of it, under the build named in `producer`. With
      // `--whole-tree`, the files the project delivers are bound as a second subject; the verdict above
      // never reads them.
      const predicate = {
        ...payload,
        next: nextPayload(nextStep({ gaps, strictGaps, hookFailed, breakdown: verdict.strictBreakdown, levelNotMet, level: verdict.require?.level ?? null }, attestedQuestion(opts, lockLevel))),
      };
      const statement = buildVerdictStatement(root, mission, predicate, { deliveredTree: opts.wholeTree ? deliveredTreeOf(root) : undefined });
      process.stdout.write(JSON.stringify(statement, null, 2) + "\n");
    } else {
      process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
    }
  }
}

/** Write one rendering whole, or exit 2 naming why it could not be written (ADR-0096 decision 3;
 *  the `--witness` precedent). Its notice goes to stderr, so stdout is the same with or without it. */
function writeRendering(flag: string, shown: string, abs: string, text: string, jsonOwnsStdout: boolean): void {
  if (process.env.RUNWARD_DRY_RUN === "1") {
    console.error(`--dry-run: ${flag} was not written (${Buffer.byteLength(text)} bytes would go to ${shown}).`);
    return;
  }
  const tmp = `${abs}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, abs);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* nothing was created: see the --witness write */ }
    const msg = `${flag} ${shown} could not be written (${(e as NodeJS.ErrnoException).code ?? "unknown"}): nothing was written.`;
    console.error(status.error(msg));
    if (jsonOwnsStdout) emitJson(errorPayload(VERSION, "usage", msg));
    process.exit(2);
  }
  console.error(`${flag} written: ${shown} (${Buffer.byteLength(text)} bytes)`);
}
