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

// ── A promise the gate cannot read ──────────────────────────────────────────────────────────────
// Each of these declared nothing and said nothing: the decision read green with its promise unread.

function reportOf(delivers, delivered = []) {
  const m = miniMission(delivers);
  try {
    for (const f of delivered) { mkdirSync(dirname(join(m.dir, f)), { recursive: true }); writeFileSync(join(m.dir, f), "export {};\n"); }
    return deliverablesReport(m.mission).map((g) => g.problem);
  } finally { m.drop(); }
}

test("a promise with no pointer the gate can read is refused, and says how to write it", () => {
  for (const list of ["`src/a.ts`", "src/a.ts, src/b.ts", "the repair and its tests", "file:Makefile", "adr:0001", ""]) {
    const problems = reportOf(list, ["src/a.ts", "src/b.ts"]);
    assert.equal(problems.length, 1, `one gap for ${JSON.stringify(list)}`);
    assert.match(problems[0], /cannot check\. Write each deliverable as file:PATH/);
  }
});

test("a bare path beside a readable pointer is refused, and names that path", () => {
  const problems = reportOf("file:src/a.ts, `src/b.ts`", ["src/a.ts", "src/b.ts"]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /names `src\/b\.ts`, which the gate cannot check/);
});

test("words around the pointers, and a comma in a test's name, are no gap", () => {
  assert.deepEqual(reportOf("file:src/a.ts (the reader, and its table), file:src/b.ts", ["src/a.ts", "src/b.ts"]), []);
  const named = reportOf('test:reports/junit.xml::"reads a, then src/b.ts"', ["reports/junit.xml"]);
  assert.equal(named.length, 1, "the citation gap alone");
  assert.match(named[0], /no applied row cites the test/);
});

test("a list that runs on over several lines is read to its end", () => {
  for (const list of ["file:src/a.ts,\nfile:src/gone.ts", "\n- file:src/a.ts\n- file:src/gone.ts"]) {
    const problems = reportOf(list, ["src/a.ts"]);
    assert.equal(problems.length, 1, JSON.stringify(list));
    assert.match(problems[0], /src\/gone\.ts, which does not resolve/);
  }
});

test("the text after the list is not part of it", () => {
  for (const after of ["\n**Relates to**: src/x.ts", "\n\nSee src/x.ts, src/y.ts", "\n## Context src/x.ts"]) {
    assert.deepEqual(reportOf(`file:src/a.ts${after}`, ["src/a.ts"]), [], JSON.stringify(after));
  }
});

test("the label in a bullet, or with its colon inside the bold, is read", () => {
  for (const label of ["- **Delivers**: file:src/gone.ts", "**Delivers:** file:src/gone.ts"]) {
    const m = miniMission(undefined);
    try {
      writeFileSync(join(m.mission, "adr", "ADR-0999-delivers.md"), adr(undefined).replace("## Context", `${label}\n\n## Context`));
      assert.equal(deliverablesReport(m.mission).length, 1, label);
    } finally { m.drop(); }
  }
});

// ── Where the list starts, stops and splits ─────────────────────────────────────────────────────
// Each case below is a change to the reader that the 2026-12-29 mutation measure found unwatched.

const BOTH = ["src/a.ts", "src/b.ts"];

test("an unreadable promise is quoted as written, and an empty one says so", () => {
  for (const list of ["", "  "]) assert.match(reportOf(list)[0], /names nothing, which the gate cannot check/, JSON.stringify(list));
  assert.match(reportOf("src/a.ts, src/b.ts", BOTH)[0], /names src\/a\.ts, src\/b\.ts, which the gate cannot check/);
});

test("a long unreadable promise is shortened past 120 characters, and only then", () => {
  const word = (n) => "x".repeat(n);
  assert.ok(reportOf(word(120))[0].includes(`names ${word(120)}, which`));
  assert.ok(reportOf(word(121))[0].includes(`names ${word(117)}..., which`));
});

test("every way of writing a path without its prefix is refused beside a readable pointer", () => {
  for (const item of ["src/bin", "b.ts", "main.c", "(`src/b.ts`)", "the file:Makefile rule"]) {
    const problems = reportOf(`file:src/a.ts, ${item}`, BOTH);
    assert.equal(problems.length, 1, item);
    assert.ok(problems[0].includes(`names ${item}, which the gate cannot check`), problems[0]);
  }
});

test("prose beside a readable pointer is not taken for a path", () => {
  for (const item of ["i.e. the reader", "the (src/b.ts) reader", "adr:0001"]) {
    assert.deepEqual(reportOf(`file:src/a.ts, ${item}`, BOTH), [], item);
  }
});

test("a comma inside a test's name does not split it, even before a path", () => {
  const problems = reportOf('test:reports/junit.xml::"reads a, src/b.ts"', ["reports/junit.xml"]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /no applied row cites the test "reads a, src\/b\.ts"/);
});

test("each bullet is its own item, however it is indented", () => {
  for (const bullet of ["- src/b.ts", "* src/b.ts", "  - src/b.ts", "-   src/b.ts"]) {
    const problems = reportOf(`file:src/a.ts\n${bullet}`, BOTH);
    assert.equal(problems.length, 1, bullet);
    assert.match(problems[0], /names src\/b\.ts, which the gate cannot check/);
  }
});

test("a wrapped line continues the item it wraps", () => {
  for (const line of ["(the reader)", "the reader - src/old.ts before", "C# reader | table **bold**"]) {
    assert.deepEqual(reportOf(`file:src/a.ts\n${line}`, BOTH), [], line);
  }
  for (const line of ["see #12, file:src/gone.ts", "C# reader, file:src/gone.ts", "one | two, file:src/gone.ts", "a **bold** word, file:src/gone.ts"]) {
    const problems = reportOf(`file:src/a.ts\n${line}`, BOTH);
    assert.equal(problems.length, 1, line);
    assert.match(problems[0], /src\/gone\.ts, which does not resolve/);
  }
});

test("a blank line, a heading, a table or the next label ends the list", () => {
  for (const end of ["   ", "  ## Context", "| a | b |", "**Relates to**: x", "- **Relates to**: x", "*   **Relates to**: x"]) {
    assert.deepEqual(reportOf(`file:src/a.ts\n${end}, src/x.ts\nand, src/y.ts`.replace("   , src/x.ts", "   "), BOTH), [], JSON.stringify(end));
  }
});

test("the label is read on the first line, after a wide bullet, or with a space before its colon", () => {
  for (const [label, first] of [["**Delivers**: file:src/gone.ts", true], ["-   **Delivers**: file:src/gone.ts", false], ["**Delivers** : file:src/gone.ts", false]]) {
    const m = miniMission(undefined);
    try {
      const body = first ? `${label}\n\n${adr(undefined)}` : adr(undefined).replace("## Context", `${label}\n\n## Context`);
      writeFileSync(join(m.mission, "adr", "ADR-0999-delivers.md"), body);
      const problems = deliverablesReport(m.mission).map((g) => g.problem);
      assert.equal(problems.length, 1, label);
      assert.match(problems[0], /names file:src\/gone\.ts, which does not resolve/);
    } finally { m.drop(); }
  }
});

// ── Which decisions promise ─────────────────────────────────────────────────────────────────────

test("a pointer the grammar refuses is one gap, with the reason", () => {
  const m = miniMission('test:reports/junit.xml::"says "hi" loud"');
  try {
    const gaps = deliverablesReport(m.mission);
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0].id, "ADR-0999");
    assert.equal(gaps[0].kind, "deliverable-missing");
    assert.match(gaps[0].problem, /names test:reports\/junit\.xml::.*, which cannot be read: .*cannot appear inside a quoted test name/);
  } finally { m.drop(); }
});

test("a gap says which file carries the promise, and every kind of gap has its kind", () => {
  const m = miniMission("file:src/gone.ts, src/b.ts");
  try {
    const gaps = deliverablesReport(m.mission);
    assert.equal(gaps.length, 2);
    for (const g of gaps) {
      assert.equal(g.id, "ADR-0999");
      assert.equal(g.file, "runward/adr/ADR-0999-delivers.md");
      assert.equal(g.kind, "deliverable-missing");
    }
  } finally { m.drop(); }
});

test("a proposed decision, or an id two files claim, promises nothing yet", () => {
  const m = miniMission("file:src/gone.ts");
  try {
    const at = (name) => join(m.mission, "adr", name);
    writeFileSync(at("ADR-0999-delivers.md"), adr("file:src/gone.ts").replace("accepted", "proposed"));
    assert.deepEqual(declaredDeliverables(m.mission), [], "proposed");
    writeFileSync(at("ADR-0999-delivers.md"), adr("file:src/gone.ts"));
    writeFileSync(at("ADR-0999-twin.md"), adr("file:src/gone.ts"));
    assert.deepEqual(declaredDeliverables(m.mission), [], "two files, one id");
  } finally { m.drop(); }
});

test("what is not a readable decision beside one is passed over, and the promise still holds", () => {
  const m = miniMission("file:src/gone.ts");
  try {
    mkdirSync(join(m.mission, "adr", "ADR-0998-folder.md"));
    writeFileSync(join(m.mission, "adr", "ADR-draft.md"), adr("file:src/other.ts"));
    writeFileSync(join(m.mission, "adr", "README.md"), adr("file:src/other.ts"));
    assert.deepEqual(declaredDeliverables(m.mission).map((d) => d.id), ["ADR-0999"]);
  } finally { m.drop(); }
});

test("a copy that is not a .md file promises nothing", () => {
  for (const name of ["ADR-0998-notes.txt", "ADR-0998-old.md.bak"]) {
    const m = miniMission(undefined);
    try {
      writeFileSync(join(m.mission, "adr", name), adr("file:src/gone.ts"));
      assert.deepEqual(declaredDeliverables(m.mission), [], name);
    } finally { m.drop(); }
  }
});

test("an id held in two journals promises once, from the journal the gate resolves it in", () => {
  const m = miniMission("file:src/gone.ts");
  try {
    mkdirSync(join(m.dir, "docs", "adr"), { recursive: true });
    writeFileSync(join(m.dir, "docs", "adr", "ADR-0999-older.md"), adr("file:src/older.ts"));
    assert.deepEqual(declaredDeliverables(m.mission).map((d) => d.file), ["runward/adr/ADR-0999-delivers.md"]);
  } finally { m.drop(); }
});

test("a journal path that is a file declares nothing, without a crash", () => {
  const m = miniMission(undefined);
  try {
    rmSync(join(m.mission, "adr"), { recursive: true });
    writeFileSync(join(m.mission, "adr"), "not a directory\n");
    assert.deepEqual(declaredDeliverables(m.mission), []);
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

test("only an applied row counts as a citation, and an unreadable deliverable is passed over", () => {
  const m = miniMission('test:reports/junit.xml::"login works"');
  try {
    mkdirSync(join(m.dir, "reports"), { recursive: true });
    writeFileSync(join(m.dir, "reports", "junit.xml"), "<testsuites></testsuites>\n");
    writeFileSync(join(m.mission, "architecture.md"), manifest('| some-rule | not-applicable | test:reports/junit.xml::"login works" |'));
    assert.equal(deliverablesReport(m.mission).length, 1, "a row that is not applied proves nothing");
    rmSync(join(m.mission, "architecture.md"));
    mkdirSync(join(m.mission, "architecture.md"));
    assert.equal(deliverablesReport(m.mission).length, 1, "a directory in the deliverable's place");
  } finally { m.drop(); }
});

test("a test file promised without a case name needs its file, and no citation", () => {
  assert.deepEqual(reportOf("test:src/a.test.ts", ["src/a.test.ts"]), []);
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
