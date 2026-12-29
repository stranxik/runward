#!/usr/bin/env node
// Records what the current analysis policy says of the trees in test/fixtures/analysis-corpus.json, for
// test/unit/analysis-policy.test.js to compare (ADR-0134 decision 3). Run it after `npm run build`, when a
// policy no release has carried yet changes its reading on purpose, and read the diff: each line of it is a
// tree whose verdict moved. The readings of a released policy are held by a digest in the test.
//
//   node scripts/record-analysis-corpus.mjs
//
// A tree is a map from a path to an index in `texts`. New trees go at the end of `trees`, never in between.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const CORPUS = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures", "analysis-corpus.json");

/** What a policy says of each tree: its findings as `check path:line`, and the words of what it leaves unread. */
export function readCorpus(corpus, policy, analyzeDelivery) {
  return corpus.trees.map((tree) => {
    const dir = mkdtempSync(join(tmpdir(), "rw-corpus-"));
    try {
      const files = Object.entries(tree).map(([rel, text]) => [rel, corpus.texts[text]]);
      for (const [rel, text] of [...files, ["runward/scaffold-lock.json", JSON.stringify({ version: 1, analysis: policy, files: {} })]]) {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), text);
      }
      const { findings, notAnalyzed } = analyzeDelivery(join(dir, "runward"));
      return { findings: findings.map((f) => `${f.check} ${f.path}:${f.line}`), disclosed: notAnalyzed.map((n) => `${n.what} (${n.files})`) };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

/** One line per text, tree and reading, so that a diff names what moved. The disclosures are kept once each. */
export function writeCorpus(corpus, path = CORPUS) {
  const lines = (list) => (list.length === 0 ? "[]" : `[\n${list.map((x) => JSON.stringify(x)).join(",\n")}\n]`);
  const readings = Object.entries(corpus.readings).map(([id, list]) => `${JSON.stringify(id)}: ${lines(list)}`).join(",\n");
  writeFileSync(path, `{\n"texts": ${lines(corpus.texts)},\n"trees": ${lines(corpus.trees)},\n"disclosures": ${lines(corpus.disclosures)},\n"readings": {\n${readings}\n}\n}\n`);
}

/** A reading as the corpus stores it: each disclosure by its index. */
export function stored(corpus, reading) {
  return reading.map(({ findings, disclosed }) => [findings, disclosed.map((what) => {
    if (!corpus.disclosures.includes(what)) corpus.disclosures.push(what);
    return corpus.disclosures.indexOf(what);
  })]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { analyzeDelivery } = await import("../dist/lib/analyze.js");
  const { DEFAULT_ANALYSIS_POLICY } = await import("../dist/lib/analysis-policy.js");
  const corpus = JSON.parse(readFileSync(CORPUS, "utf8"));
  corpus.readings[DEFAULT_ANALYSIS_POLICY] = stored(corpus, readCorpus(corpus, DEFAULT_ANALYSIS_POLICY, analyzeDelivery));
  writeCorpus(corpus);
  console.log(`${corpus.trees.length} trees recorded under ${DEFAULT_ANALYSIS_POLICY}`);
}
