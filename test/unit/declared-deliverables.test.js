// ADR-0131: a decision names the files and tests it delivers (`**Delivers**:`), and the gate checks
// their presence and citation on a strict run.
//
// The label is read the way `**Status**` and `**Nature not carried**` are read: one bold label in the
// decision's body, through the same journal, never a registry beside it. Presence resolves every
// pointer; citation requires every `test:` name to appear on an applied row. The gap family is
// `deliverable-missing`, refused, exit 1. Opt-in: a decision without the label changes nothing, and a
// run with no such decision keeps its bytes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { declaredDeliverables, deliverablesReport } from "../../dist/lib/conformance.js";
import { conformanceRowsLocated } from "../../dist/lib/check-contract.js";
import { computeVerdict } from "../../dist/lib/verdict.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "dist", "cli.js");

/** A decision record the structure contract accepts, carrying the given `**Delivers**` line, or none. */
function adr(delivers) {
  const label = delivers === undefined ? "" : `\n**Delivers**: ${delivers}`;
  return `# ADR-0999: the repair is named, not only promised

**Date**: 2026-12-26
**Status**: accepted
${label}
## Context

A decision that promises a repair creates no machine-readable expectation, so the gate stayed green
while the repair's files and tests were absent. This decision names what it delivers so the gate can
hold it to that promise.

## Reevaluation trigger

Reopen when the gate reports a false red, or when the pointer grammar cannot name a deliverable this
decision declares.
`;
}

/** A minimal mission: `runward/` with one ADR, and nothing else. `deliverablesReport` reads the
 *  journal and the gated manifests, nothing more. */
function miniMission(delivers) {
  const dir = mkdtempSync(join(tmpdir(), "rw-delivers-"));
  const mission = join(dir, "runward");
  mkdirSync(join(mission, "adr"), { recursive: true });
  writeFileSync(join(mission, "adr", "ADR-0999-delivers.md"), adr(delivers));
  return { dir, mission, drop: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A manifest with one applied row, so a cited test name has a place to live. */
function manifest(row) {
  return [
    "# Architecture", "",
    "## Rule conformance", "",
    "| Rule | Status | Evidence |",
    "|---|---|---|",
    row, "",
  ].join("\n");
}

// ── Presence ─────────────────────────────────────────────────────────────────────────────────────

test("a decision that delivers a missing file is refused as deliverable-missing", () => {
  const m = miniMission("file:src/repaired.ts");
  try {
    assert.deepEqual(declaredDeliverables(m.mission).map((d) => d.id), ["ADR-0999"], "the reader found the label");
    const gaps = deliverablesReport(m.mission);
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0].kind, "deliverable-missing");
    assert.equal(gaps[0].id, "ADR-0999");
    assert.match(gaps[0].problem, /does not resolve/);
  } finally { m.drop(); }
});

test("the same decision is green once the file exists, with no false red", () => {
  const m = miniMission("file:src/repaired.ts");
  try {
    mkdirSync(join(m.dir, "src"), { recursive: true });
    writeFileSync(join(m.dir, "src", "repaired.ts"), "export {};\n");
    assert.deepEqual(deliverablesReport(m.mission), []);
  } finally { m.drop(); }
});

test("a pointer that resolves to a directory is not a delivered file", () => {
  const m = miniMission("file:src/sub");
  try {
    mkdirSync(join(m.dir, "src", "sub"), { recursive: true });
    const gaps = deliverablesReport(m.mission);
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0].kind, "deliverable-missing");
    assert.match(gaps[0].problem, /directory, not a file/);
  } finally { m.drop(); }
});

// ── Citation ─────────────────────────────────────────────────────────────────────────────────────

test("a test whose name no applied row cites is refused, even though the file exists", () => {
  const m = miniMission('test:reports/junit.xml::"login works"');
  try {
    mkdirSync(join(m.dir, "reports"), { recursive: true });
    writeFileSync(join(m.dir, "reports", "junit.xml"), "<testsuites></testsuites>\n");
    const gaps = deliverablesReport(m.mission);
    assert.equal(gaps.length, 1, "presence alone must not read as delivered");
    assert.equal(gaps[0].kind, "deliverable-missing");
    assert.match(gaps[0].problem, /no applied row cites the test "login works"/);
  } finally { m.drop(); }
});

test("a test name an applied row cites reaches the verdict and is green", () => {
  const m = miniMission('test:reports/junit.xml::"login works"');
  try {
    mkdirSync(join(m.dir, "reports"), { recursive: true });
    writeFileSync(join(m.dir, "reports", "junit.xml"), "<testsuites></testsuites>\n");
    writeFileSync(join(m.mission, "architecture.md"), manifest('| some-rule | applied | test:reports/junit.xml::"login works" |'));
    assert.deepEqual(deliverablesReport(m.mission), []);
  } finally { m.drop(); }
});

// ── Opt-in ───────────────────────────────────────────────────────────────────────────────────────

test("a decision without the label changes nothing", () => {
  const m = miniMission(undefined);
  try {
    assert.deepEqual(declaredDeliverables(m.mission), []);
    assert.deepEqual(deliverablesReport(m.mission), []);
  } finally { m.drop(); }
});

// ── The strict verdict ───────────────────────────────────────────────────────────────────────────
// Exit 1, counted once, and back to green: the whole point of the gap is that a promise read green
// while its files were absent. The example mission is green out of the box, so a single planted
// promise is the only thing standing.

const REFERENCE = mkdtempSync(join(tmpdir(), "rw-delivers-ref-"));
execFileSync(process.execPath, [CLI, "init", "--yes", "--example"], { cwd: REFERENCE, stdio: "pipe" });

function referenceMission() {
  const dir = mkdtempSync(join(tmpdir(), "rw-delivers-case-"));
  cpSync(REFERENCE, dir, { recursive: true });
  return { dir, mission: join(dir, "runward"), drop: () => rmSync(dir, { recursive: true, force: true }) };
}

test("strict: an undelivered promise reddens a green mission, and delivering it restores the green", () => {
  const m = referenceMission();
  try {
    const before = computeVerdict(m.mission, { strict: true });
    assert.equal(before.exitCode, 0, "the example is green before the promise");
    assert.equal(before.strictGaps, 0);

    mkdirSync(join(m.mission, "adr"), { recursive: true });
    writeFileSync(join(m.mission, "adr", "ADR-0999-delivers.md"), adr("file:src/repair.ts"));
    const red = computeVerdict(m.mission, { strict: true });
    assert.equal(red.exitCode, 1, "an undelivered promise refuses the gate");
    assert.equal(red.strictBreakdown.declaredDeliverables, 1, "one opt-in count, one gap");
    assert.equal(red.strictGaps, before.strictGaps + 1);
    assert.equal(red.declaredDeliverables.length, 1);
    assert.equal(red.declaredDeliverables[0].kind, "deliverable-missing");

    mkdirSync(join(m.dir, "src"), { recursive: true });
    writeFileSync(join(m.dir, "src", "repair.ts"), "export {};\n");
    const green = computeVerdict(m.mission, { strict: true });
    assert.equal(green.exitCode, before.exitCode, "delivered: the run returns to green, no false red");
    assert.equal(green.strictGaps, before.strictGaps);
    assert.ok(!("declaredDeliverables" in green.strictBreakdown), "a run with no open promise keeps its breakdown keys");
  } finally { m.drop(); }
});

test("the JSON conformance table carries the gap with its kind", () => {
  const m = referenceMission();
  try {
    mkdirSync(join(m.mission, "adr"), { recursive: true });
    writeFileSync(join(m.mission, "adr", "ADR-0999-delivers.md"), adr("file:src/repair.ts"));
    const rows = conformanceRowsLocated(computeVerdict(m.mission, { strict: true }));
    const gap = rows.find((r) => r.kind === "deliverable-missing");
    assert.ok(gap, "the machine table names the gap by kind");
    assert.equal(gap.scope, "deliverables");
    assert.equal(gap.rule, "ADR-0999");
  } finally { m.drop(); }
});
