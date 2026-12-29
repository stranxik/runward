# Runward

![runward: your agent says it’s done, runward asks for the proof](https://raw.githubusercontent.com/stranxik/runward/main/assets/og-image-en.jpg)

[<img alt="npm" height="28" src="https://raw.githubusercontent.com/stranxik/runward/main/assets/npm-badge.png">](https://www.npmjs.com/package/runward) [![Docs](https://img.shields.io/badge/Docs-runward.dev-0a0a0a?style=for-the-badge)](https://runward.dev/docs) [![GitHub Marketplace](https://img.shields.io/badge/Marketplace-runward%20gate-2ea44f?style=for-the-badge&logo=github)](https://github.com/marketplace/actions/runward-gate) [![License: MIT](https://img.shields.io/badge/License-MIT-0a0a0a?style=for-the-badge)](LICENSE) [![Doctrine: CC BY-ND 4.0](https://img.shields.io/badge/Doctrine-CC%20BY--ND%204.0-C9A45C?style=for-the-badge)](https://github.com/stranxik/designing-and-running-agentic-systems) [![Support via Ko-fi](https://img.shields.io/badge/%E2%98%95%20Support%20via%20Ko--fi-orange?style=for-the-badge)](https://ko-fi.com/stranxik)

**Your agent says it's done. runward asks for the proof.**

runward is a command your coding agent runs before it tells you it is finished. For each thing it claims, it has to point somewhere: a file, a function, a test. The command follows every pointer. There is no model in it. What points nowhere is refused.

It does not tell you the work is good. It tells you whether each claim leads to something that exists. The judgment stays yours.

Your coding agent (Claude Code, Cursor, Codex…) is great at producing code. The harder question is who checks the decisions that make a system survive *after* the code ships — the architecture, where things run, how it's secured, how it's handed over.

Runward is an open-source delivery methodology for AI-assisted software engineering — a discipline made executable, not a library you import. It doesn't replace your agent; it gives it a way to work through a full engineering mission, from framing to handover, and then **verifies, deterministically**, that the load-bearing decisions were actually made and written down. Same input, same verdict; no prompt can talk it into passing.

The core idea: don't ask an LLM whether the engineering process was followed. Verify it with plain code.

**See it catch something, in about two minutes.** Scaffold the filled reference mission (green), rename one function everywhere (the tests stay green), and the gate goes red: the floor note and the threat model still cite the old name. Repair the two pointers, green again. Six lines to paste as one block (Node.js 22.12+ and git; the second `--yes` skips the wizard's questions, which would otherwise read the pasted lines below as answers):

```bash
mkdir runward-demo && cd runward-demo && git init -q
npx --yes runward@0.48.0 --yes init --example
grep -rl guardFields code/src | xargs sed -i.bak 's/guardFields/validateFields/g'
(cd code && npm install && npm test)
npx --yes runward@0.48.0 check --strict
sed -i.bak 's/#guardFields/#validateFields/' runward/floor.md runward/governance/threat-model.md && npx --yes runward@0.48.0 check --strict
```

The red lines name the file, the rule and the reason; the walkthrough, with the verdict carried away as a file anyone can re-check offline, is [your first mission in 15 minutes](https://github.com/stranxik/runward/blob/main/docs/first-mission.md). Always run a pinned `npx --yes runward@<version>`: a bare `npx runward` silently runs an older runward installed globally, if there is one. When you want it on your own project, `npx --yes runward@0.48.0 init` starts a blank mission, and `runward spec-check` checks a spec you already have, no mission needed ([below](#check-a-spec-you-already-have)). MIT, zero key, zero network by default.

> Spec Kit, OpenSpec and BMAD take you to tested, sometimes merged code. Runward pilots the whole mission — and picks up their output if you use them. What none of them *structures* is the run: governed memory, resilience, execution security, continuous evaluation, transmission.

## Documentation

The full documentation is at **[runward.dev/docs](https://runward.dev/docs)** — written for humans and coding agents alike, with a Markdown twin (`.md`) and a copy-to-clipboard button on every page.

- **[Quickstart](https://runward.dev/docs/getting-started/quickstart/)** — from an empty directory to a green `runward check`.
- **[Concepts: the deterministic gate](https://runward.dev/docs/concepts/the-gate/)** — what the gate verifies, and why it is deterministic and zero-LLM.
- **[The six phases](https://runward.dev/docs/concepts/six-phases/)** — the gated delivery spine, phase by phase.
- **[From an AI agent](https://runward.dev/docs/operating/from-an-agent/)** — how an agent installs and drives runward end to end.
- **[Compliance evidence](https://runward.dev/docs/compliance/evidence/)** — framed for ISO 42001, NIST AI RMF and the EU AI Act, exported as OSCAL.
- **[How it compares](https://runward.dev/docs/compare/)** — Spec Kit, BMAD, Kiro, OpenSpec, Spec Kitty: sourced, from their own docs.
- **[Case study: dropyour](https://runward.dev/docs/case-study/)** — a real product shipped with runward, the trail gate by gate.
- **[Open beta](https://github.com/stranxik/runward/blob/main/docs/beta.md)** — run runward on a repository of yours, free and self-service, with a weekly support slot; the criteria and what is asked in return.

## Why

Runward exists to carry an agentic system across the stretch where nearly everything dies today: between the demo and production. Not because the model is weak, but because nobody can evaluate a non-deterministic behavior, govern it, or say in advance when it fails. These are architecture problems, not model problems. The industry's own signal is unambiguous: model vendors now deploy engineers directly into client organizations, because the bottleneck has moved from the model to its integration into the real world.

Spec-driven frameworks answered the first half of that problem: write the right thing. Runward structures the second half: ship it, run it, hand it over.

Agentic systems break four assumptions of classical distributed engineering. The core component is **non-deterministic**: same input, different output, by design. **Input is indistinguishable from instruction**: anything the model reads can try to command it, so prompt injection is structural, not a bug to patch. **Forgetting becomes an engineering problem**: memory that only grows drowns the signal, so decay, invalidation and consolidation have to be designed, not hoped for. And the **blast radius is unprecedented**: an agent with tools acts on the world, so a bad output is no longer just a bad answer.

Runward is the **FDE (Forward Deployed Engineer) method** made executable — the way those embedded engineers deliver, written down and gated. Its guiding principle: the architecture frames the model, never the other way around — the model and the infrastructure are adapter decisions behind stable contracts. That is a fifty-year-old lesson applied to a new unstable component: every time software absorbed one (I/O, frameworks, now models), the answer was a stable contract in front and the unstable part behind — information hiding (Parnas, 1972), ports and adapters (Cockburn, 2005), and now this. The default shape is a modular, hexagonal core — a *default*, not a requirement: the gate checks the decision was confronted and traced, never the style ([when to use Runward](https://github.com/stranxik/runward/blob/main/docs/when-to-use.md)). From there, a delivery spine: six phases, five of them gated (a gate: a checkpoint you cross on evidence, never on assertion), each with a Definition of Ready and a Definition of Done, a decision matrix, and 64 craft rules — the detail is in the sections below.

## Who it's for — and when

Three profiles, three doors into the same method:

| You are | Where you enter |
|---|---|
| **A tech lead with a working prototype** that must now hold production | The brownfield workflow: characterize the existing system before touching anything |
| **An operator or consultant delivering an agentic system for a client**, especially in a regulated sector | Frame: day one is a conversation with your sponsor, not code |
| **A team finishing a spec** with Spec Kit, OpenSpec or BMAD | Your spec becomes the input of framing; the gates continue from there |

**When NOT to use it.** An already-specified tooling request with no production stakes. Recurring operations — Runward hands over, it does not operate. A pure content or assistant use case, with no tools and no blast radius. And if you want a framework that decides for you: Runward makes *you* decide, at every gate.

**Monday morning.** Install, run `runward init`, and fill `runward/framing.md` with your sponsor — a conversation, not code. Day one produces a framing note and a mission contract. The first code you write is the floor — weeks in, not months.

**The honest timeline** — the one the mission contract states. Framing takes days. An executable floor takes weeks. Iteration is paced by evidence, and handover ends the mission. No dates promised; gates crossed on proof.

The cost is discipline: one accountable operator, governance from day zero, and every structural decision written as an ADR (Architecture Decision Record: a dated, locked decision with a re-evaluation trigger). The longer version — the three entry scenarios told concretely, the anti-cases, what you hold at the end — is in [When to use Runward, and when not to](https://github.com/stranxik/runward/blob/main/docs/when-to-use.md).

## Install

```bash
npx --yes runward@0.48.0 init --example
npx --yes runward@0.48.0 init
npx --yes runward@0.48.0 --yes init
npx --yes runward@0.48.0 init --tools claude,cursor,copilot,gemini,windsurf
npm install -g runward@0.48.0
```

In order: a filled reference mission, green out of the box; the interactive wizard (blank templates for your own mission); the same without questions, defaults (CI-friendly); the tool profiles you want; or install it once and type `runward <command>`.

**Fastest way to see what runward does:** `npx --yes runward@0.48.0 init --example` scaffolds the `request-triage` reference mission already filled and ends by running `check --strict` itself — every gate green, in one command. Then `cd code && npm install && npm run demo` runs five requests end to end; one of them (req-005) carries an account reference the model invented, and you watch the deterministic guard refuse to route on it, fail-closed. `runward compliance iso-42001` emits an audit-ready OSCAL pack from the traced decisions. When you're ready, `npx --yes runward@0.48.0 init` (no `--example`) starts your own mission from blank templates.

**Install the gate where you already work — honestly tiered by how hard it blocks:**

- **Hard, at merge (CI):** the [GitHub Action](https://github.com/marketplace/actions/runward-gate) — `uses: stranxik/runward@<sha>` as a required status check — or the GitLab CI/CD template, `include:`d from the release asset pinned by `integrity:` and required by *Pipelines must succeed* ([`docs/gitlab.md`](https://github.com/stranxik/runward/blob/main/docs/gitlab.md), with what each GitLab tier can and cannot enforce). This is the load-bearing gate.
- **Advisory, at turn end (by design):** plugins/hooks for Claude Code (`/plugin marketplace add stranxik/runward` → `/plugin install runward-gate@runward`), Gemini CLI, Codex, and Copilot — each runs the gate when the agent finishes a turn; none of them blocks (the command ends with `|| true`), and none is documented to put the verdict in front of the model (its plain output goes to the harness's log: [`packaging/README.md`](https://github.com/stranxik/runward/blob/main/packaging/README.md) has the table). The operator owns the crossing; the hard stop is CI (ADR-0012, ADR-0028), and `runward wire --install` arms the session gate.
- **Advisory, per-tool or observational:** Cursor (its `stop` cannot block; the shipped hook observes) and Kiro (its `Stop` cannot block; the shipped hook runs per tool, `PreToolUse`, and adds the verdict to the agent's context without blocking).
- **Discovery only, never a gate:** an MCP descriptor — an MCP tool is model-controlled, so a check behind it is skippable, and a skippable check is not a gate (ADR-0029).

The full per-channel map, with install commands, is [`docs/distribution.md`](https://github.com/stranxik/runward/blob/main/docs/distribution.md). The operator installs; none is privileged.

**Regenerate the reports your rows cite, out of the agent's reach.** A gate that reads the JUnit, SARIF or coverage report the agent committed vouches for what the agent wrote. The recipes of [`runward-integrations`](https://github.com/stranxik/runward/blob/main/packages/runward-integrations/README.md) (MIT, outside the verdict, ADR-0122) are CI steps taken from this repository at a pinned commit, for GitHub Actions and GitLab CI, that regenerate a report from your project's own tools before the gate reads it. Each one ships the `requires:` rows its report satisfies, a control (a planted sabotage the gate lets through on the committed report and refuses once the step ran) and a named maintainer, and is counted only while that control passes:

<!-- runward-integrations:count — generated from the recipes' manifests by `node packages/runward-integrations/src/cli.js count --write`; CI refuses a text that counts a recipe whose control does not pass on the tree (runward ADR-0122 decision 3) -->
| Recipe | Report | `requires:` | Steps | Level of its report | Maintainer | Count |
|---|---|---|---|---|---|---|
| [`sarif`](https://github.com/stranxik/runward/blob/main/packages/runward-integrations/recipes/sarif/manifest.json) | SARIF 2.1.0 | `sarif` | GitHub Actions, GitLab CI | `declared` as a CI step; `attested` as a runward-run leg, once the run is signed | stranxik | counted: its control passed on 2026-12-29, with runward 0.48.0 |
| [`junit`](https://github.com/stranxik/runward/blob/main/packages/runward-integrations/recipes/junit/manifest.json) | JUnit XML | `junit` | GitHub Actions, GitLab CI | `declared` as a CI step; `attested` as a runward-run leg, once the run is signed | stranxik | counted: its control passed on 2026-12-29, with runward 0.48.0 |
| [`coverage`](https://github.com/stranxik/runward/blob/main/packages/runward-integrations/recipes/coverage/manifest.json) | LCOV | `coverage` | GitHub Actions, GitLab CI | `declared` as a CI step; `attested` as a runward-run leg, once the run is signed | stranxik | counted: its control passed on 2026-12-29, with runward 0.48.0 |

**Counted: 3** (`sarif`, `junit`, `coverage`). **Not counted: 0**.
<!-- /runward-integrations:count -->

New here? Follow [your first mission in 15 minutes](https://github.com/stranxik/runward/blob/main/docs/first-mission.md).

### Check a spec you already have

No mission needed. `runward spec-check` reads a spec (Spec Kit, OpenSpec, BMAD or plain markdown): every list item under a heading that names `acceptance` or `criteria` (and any line there carrying a pointer) is a criterion, and each one must carry a typed pointer to something in the repository.

```markdown
## Acceptance criteria

- AC1: a transfer above 10 000 EUR without a second approver is refused. Evidence: test:reports/junit.xml::rejects a large transfer without a second approver
- AC2: the rule lives in one function. Evidence: file:src/transfer.js#approve
```

```bash
node --test --test-reporter=junit --test-reporter-destination=reports/junit.xml
npx --yes runward@0.48.0 spec-check specs/four-eyes/
```

The first line writes the JUnit report the `test:` pointer of AC1 reads (commit it with the change it reports on); the second takes a spec file or the feature directory, and `--json` gives the same verdict as data.

**What red means** (exit 1): a criterion has no `file:`/`test:` pointer, or its pointer does not resolve: the file is absent or empty, the `#symbol` is not in it, the `::test name` is not in the file, or, pointed at a committed JUnit report, the test case is absent or recorded red; given several files or a directory, an identifier the bundle references and none of its files declares is red too. Exit 2: no spec found, or no acceptance-criteria section. **What green does not mean**: that the code satisfies the criterion. It checks the link, never the meaning. A `test:` pointer at a test *source* file proves the name is there, not that the test passes; point it at a committed JUnit report to require green, and keep in mind that runward runs no test, so a stale report reads as it was committed: `check --strict` counts the rows judged on one, and the [freshness recipe](https://github.com/stranxik/runward/blob/main/docs/recipes/junit-freshness-in-ci.md) regenerates the report in your CI and refuses on a difference. In CI, the [Action](https://github.com/stranxik/runward/blob/main/action.yml) takes a `spec:` input that runs it after the gate, and `check: 'false'` runs it alone on a repository with no mission.

### Commands

| Command | What it does |
|---|---|
| `runward init` | Scaffold the mission structure (wizard: entry mode, stopping tier, tool profiles) |
| `runward check` | **Gate audit**: which deliverable, expected at which phase, is missing, started, or filled — exit code 1 on gaps |
| `runward check --strict` | **Conformance gate**: verifies each phase's rule-conformance manifest — every CRITICAL/HIGH craft rule mapped to the phase is accounted for (applied with evidence, deviated with an ADR, or reasoned `n/a`) — **and verifies the evidence itself**: typed pointers (`file:PATH[:LINE][#SYMBOL]`, `test:PATH[::NAME]`, `adr:NNNN`) must resolve to real, non-empty content; a signed rule's evidence must match the rule's `signature:`; a stale pointer (drift) fails the gate. **Deterministic and zero-LLM**: it proves a decision was traced and points at something real, never the code's quality, and cannot be jailbroken by injection — rerun it and get the same verdict. Under the analysis policy a new mission pins ([ADR-0118](https://github.com/stranxik/runward/blob/main/docs/adr/ADR-0118-built-in-analyzers-read-the-delivered-code-against-what-the-mission-declares-under-a-policy-it-pins.md)), it also reads the delivered TypeScript, JavaScript and Rust, never running it, against what the mission declares — what its domain core may import, code execution and process spawning, credentials of a known format, test cases that assert nothing, cited symbols that are placeholders — and refuses on a finding; other languages are listed as not analysed |
| `runward check --freeze` | **Seal a green gate**: hashes every resolvable evidence file into `runward/evidence-lock.json` (SHA-256, committed); a JUnit report is hashed by its cases and their verdicts, not its timings ([ADR-0102](https://github.com/stranxik/runward/blob/main/docs/adr/ADR-0102-whether-the-seal-hashes-a-junit-report-by-what-the-gate-reads-of-it-rather-than-its-bytes.md)). A sealed file that later changes or disappears fails `check --strict` until you re-verify and re-seal — silent post-merge erosion becomes loud. Refuses to seal a red gate. **Seal what has stopped moving** — a handover, a release, a version entering operation; sealing a deliverable still under active edit makes every expected change loud, which trains you to re-seal without reading ([ADR-0021 amendment](https://github.com/stranxik/runward/blob/main/docs/adr/ADR-0021-blocking-drift-and-evidence-sealing.md)) |
| `runward check --attest` | **The verdict as a portable attestation**: wraps the `--json` verdict in an **unsigned** in-toto Statement (predicate `https://runward.dev/verdict/v1`) whose subject digest binds it to the mission state: every file under `runward/` and every evidence file the manifests cite, nothing else. It names the runward build that produced it (`producer`: version, package URL, build digest). `--whole-tree` adds a second subject, every file the project delivers (what its own `.gitignore` files do not ignore, read without git), so that any change to one of them is named; the verdict never reads it. Committing it is your gesture, and signing it stays under your own key — runward holds none ([ADR-0055](https://github.com/stranxik/runward/blob/main/docs/adr/ADR-0055-the-verdict-is-a-standards-legible-attestation.md), [ADR-0113](https://github.com/stranxik/runward/blob/main/docs/adr/ADR-0113-verify-says-verified-only-for-what-it-re-derives-names-what-it-covers-and-sends-an-attestation-back-to-the-runward-that-produced-it.md)) |
| `runward check --sarif` | **The verdict as annotations**: emits the gate's own findings as a SARIF 2.1.0 log — each gap on the manifest row that carries it, so a reviewer reads it in the pull request instead of a CI log. Upload it with your forge's code-scanning step; runward writes the file and never calls an API. The declared non-scope travels in every rule's description, so keeping the findings while dropping the caveat has to be deliberate |
| `runward check --vsa --resource-uri <uri>` | **The verdict, in the ecosystem's own words**: a SLSA Verification Summary Attestation, so a policy engine (Kyverno, OPA) admits or refuses a deployment without learning anything about runward. It claims **no SLSA level** — `verifiedLevels` carries a custom value, because runward verifies a delivery gate and never looked at your build pipeline — and a declared horizon travels inside the level, so a prefix verdict cannot be read as a finished mission. Recipes in [`docs/interop.md`](https://github.com/stranxik/runward/blob/main/docs/interop.md) |
| `runward check --strict --witness <file>` | **The verdict's witness, for a separate checker**: also writes the facts the strict verdict relied on (each manifest row, each pointer with the file it resolved to and that file's digest, each rule's digest, the expected rule sets, the cited ADRs, every term counted against the verdict) as one canonical JSON file (`runward-witness/1`), so a small program that shares no code with runward can re-check them on the tree. Opt-in; stdout and the exit code are the same with or without it, and a checker's answer never changes them. Its families not yet carried are listed in the file (`notWitnessed`). Specified by [`docs/spec/witness.md`](https://github.com/stranxik/runward/blob/main/docs/spec/witness.md) ([ADR-0089](https://github.com/stranxik/runward/blob/main/docs/adr/ADR-0089-the-verdict-carries-its-witness-a-small-checker-that-shares-no-code-re-checks-it.md)) |
| `runward check --strict --codequality <file> --junit <file>` | **The verdict where GitLab Free shows it, with no token**: also writes the same verdict as a Code Quality report (one issue per cause at its file and line, `blocker` or `info` for a deferred deliverable, a fingerprint stable across runs and row moves) and as a JUnit XML (one failing case per cause, one skipped case per deferred deliverable, one `runward gate` case that fails with exit 1; no test is executed and the suites say so). Both come from the list the SARIF log is spelled from, beside any stdout document of the same run; stdout and the exit code are unchanged, and a file that cannot be written is exit 2. Neither is a security report, and runward refuses a JUnit it wrote when a row cites it as evidence ([ADR-0096](https://github.com/stranxik/runward/blob/main/docs/adr/ADR-0096-code-quality-and-junit-renderings-of-the-verdict-and-why-runward-gaps-are-not-filed-as-vulnerabilities.md)) |
| `runward check --through <phase>` | **Declared-horizon gate**: judges a *prefix* of the arc — clean through the phase you declare, every later deliverable listed as explicitly deferred (`horizon` in the JSON and the attestation) — so a green prefix can never be read as a finished mission ([ADR-0053](https://github.com/stranxik/runward/blob/main/docs/adr/ADR-0053-the-construction-gate-certifies-a-declared-horizon.md)) |
| `runward verify <attestation>` | **Offline re-check**: under the build that produced the attestation, re-derives every field of it from the current tree and compares them both ways, so a drifted tree, a tampered field, a field added or a field removed fails, loud (exit 1); it says what the digest binds and that every other file is not covered, unless the attestation binds the whole delivered tree, whose changes it names file by file. An attestation produced by another runward build is answered by that build: exit 2, with the `npx` command that re-derives it, never a forgery verdict. No network, no trust root, no key. Also re-hashes `bundle` manifests |
| `runward bundle <artifacts…>` | **One provenance for an assessor**: binds already-emitted artifacts (the verdict attestation, the evidence seal, an OSCAL pack, an SBOM…) into a single in-toto manifest, each referenced by raw SHA-256 — re-verifiable by `runward verify` or any cosign/in-toto tool |
| `runward spec-check <spec…>` | **Deterministic spec conformance**: every acceptance criterion in a spec (Spec Kit, OpenSpec, BMAD — format-agnostic markdown) must be *linked* to a delivered artifact that resolves, at the depth its pointer declares. Give it a **bundle** — several files, or the feature directory (`specs/<feature>/`) — and it also checks the delta's internal consistency: every criterion identifier the bundle references (`AC3` in `tasks.md`) must be declared by some file of it. Linkage and reference integrity, never a judgment that a criterion is semantically met ([ADR-0056](https://github.com/stranxik/runward/blob/main/docs/adr/ADR-0056-the-evidence-layer-widens.md)) |
| `runward manifest` | **Conformance-table plumbing**: overview of the five gated manifests; `--sync` scaffolds the *form* — missing rows appended with an empty status (the gate refuses them until you decide), renamed rules migrated in place — and never touches the *content*: no status set, no evidence written, no row deleted |
| `runward rules` | **The rule set as data**: the effective set (your mission's copy, else the package's) with impact, phases, OWASP ASI and signatures; `--json` is a stable, versioned machine contract for dashboards, editor extensions and CI annotations |
| `runward explain <rule>` | **The why, inline**: a rule's contract (impact, phases, ASI, signature, rationale) and its full text — no doctrine excavation; renamed slugs answer with their migration |
| `runward status` | Mission snapshot: current gate, decision journal (ADRs), workflows |
| `runward doctor` | Environment and installation checks |
| `runward wire` | **Harness → channel**: detect the AI harness running the command (via a runtime signal, else a config file) and recommend the matching auto-trigger channel. Read-only without a flag — it detects, and where runward installs natively (Claude Code, Kiro) names both tiers: the advisory sample (reports, never blocks) and `runward wire --install`, the armed tier the operator runs in their own terminal (ADR-0065; refused to an agent and without a TTY). On `undetermined`, the agent asks the operator which tool they use. `--json` for agent consumption |
| `runward update` | Refresh `runward/workflows/`, `rules/` and `adapters/` from the package — mission state never touched, local edits preserved unless `--force`. `--corpus <path>` vendors your org's shared rule corpus from a **local directory** (a path, never a registry coordinate): resolved from committed bytes with no fetch, the version pin recorded, drift reported — advisory, it never gates ([ADR-0057](https://github.com/stranxik/runward/blob/main/docs/adr/ADR-0057-the-shared-corpus-is-pinned-without-a-registry.md)) |
| `runward characterize` | **Read-only inventory** of an existing codebase (brownfield / retro-documentation) → `runward/characterization.md`: dependencies and lockfiles, entrypoints, CI, tests, git-log shape. Deterministic and zero-LLM; it parses artifacts at rest and never runs, builds, or writes to your code. Facts, not decisions — reconstructing the *why* stays yours. `--mine` also drafts candidate ADRs as `DRAFT-*` hypotheses; without it, none is drafted |
| `runward compliance <regime>` | **Assemble a regime-framed evidence pack** (`iso-42001`, `nist-ai-rmf`, `eu-ai-act`) from the mission's artifacts → `runward/compliance/…`: a human readiness *draft* (OWASP ASI coverage, rule-conformance status, ADR journal, with the operator-only sections flagged) **and a machine-readable OSCAL** component-definition to feed your GRC/auditor tool. Deterministic, read-only, zero-LLM — supporting evidence, never a compliance claim. The regime mapping is **versioned data** (`--regime-version` pins the lens; the pack stamps which version produced it). The mapping itself is a published, citable mini-spec: [docs/spec/runward-oscal-mapping.md](https://github.com/stranxik/runward/blob/main/docs/spec/runward-oscal-mapping.md) |

Global flags: `--yes`, `--dry-run`, `--verbose`, `--no-color`. Exit codes: 0 success, 1 gaps/warnings, 2 missing prerequisite, 5 (`check --strict`) no gap, below the level of proof the run requires: nothing verified mechanically, which `--require traced` accepts by name (ADR-0114), or, when the run asks for `re-derived` or `attested` (with `--require`, or by `"requiredLevel"` in the mission's `runward/scaffold-lock.json`, which `init` writes as `re-derived` in a new mission's lock), a row below that level, named with what holds it there (ADR-0119; `attested` reads the reports, run Statement and signature bundle `runward-run` leaves in the tree, and counts the signature without verifying it, ADR-0120).

Machine output: `check`, `verify`, `spec-check`, `rules`, `explain`, `wire`, `ratify --list`, `status`, `doctor`, `manifest`, `propose`, `report` and `compliance` take `--json`, one JSON document on stdout and nothing else, the exit code unchanged (schemas in [`docs/interop.md`](https://github.com/stranxik/runward/blob/main/docs/interop.md)).

The gate's exit code is a **port**: `runward/adapters/` ships inert sample wiring so the gate runs at each harness's natural moment.

**Install runward from where you already work.** Beyond the copy-in adapters, runward publishes distributable packagings across every channel that can carry a real gate — see the install block above and the full map in [`docs/distribution.md`](https://github.com/stranxik/runward/blob/main/docs/distribution.md). The git `pre-commit` and CI adapters are **agent-agnostic** — they gate whatever agent produced the code (Codex, Claude, Cursor, Copilot, Gemini); the Claude Code `Stop`-hook is one example of a per-harness turn-end hook, not a privileged one. You copy an adapter in; runward never installs or runs one for you.

`init` creates:

```
your-project/
├── AGENTS.md                    # vendor-neutral agent charter (the "law" file)
├── runward/
│   ├── framing.md               # problem, value, observable success criterion, floor vs target
│   ├── mission-contract.md      # one-page steering contract: engagements, DoD, gates
│   ├── architecture.md          # boundaries, ports, integration protocol — stack stays open
│   ├── execution-topology.md    # per-port placement: location family, data class, sovereignty (gated)
│   ├── decision-matrix.md       # 22 arbitrations: one sober default + one explicit trigger each
│   ├── reference-stack.md       # default adapter kit per layer, with evolution triggers
│   ├── shared-bricks.md         # bricks beyond the app: placement families, brick matrix, sovereignty by data class
│   ├── floor.md                 # the smallest system that proves value on real traffic
│   ├── handover.md              # the succession, proven: kit index, redone-task proof, named owner
│   ├── adr/                     # one ADR per structural decision, with re-evaluation trigger
│   ├── rules/                   # 64 craft rules your agent applies while building
│   ├── governance/
│   │   ├── threat-model.md      # lethal trifecta, 2-of-3 rule on the context window
│   │   ├── evaluation-rubric.md # test the deterministic, evaluate the non-deterministic
│   │   ├── observability-schema.md
│   │   └── usage-registry.md    # one row per deployment: risk class, data classes, action scopes, owner
│   ├── contracts/               # port contracts (versioned, additive, tolerant reader)
│   ├── runbook.md               # recovery runbook for the team that inherits the system
│   ├── adapters/                # inert samples that run the gate at each harness seam (git, GitHub/GitLab CI, Claude Code, Kiro, BMAD)
│   └── workflows/               # the method, executable by your agent
└── .claude/ | .cursor/          # tool profiles (--tools)
```

## The method: six phases, five of them gated

Each phase has entry conditions (Definition of Ready) and a Definition of Done. You do not move on assertion; you move on evidence.

**Phase 4 carries no gate, and that is a decision, not an omission.** `iterate` has no deliverable that is filled once and done — it is a posture, not a milestone — so making it a sixth gated phase would mean gating on a file that is never finished. [ADR-0033](https://github.com/stranxik/runward/blob/main/docs/adr/ADR-0033-status-reports-real-lifecycle-position-state-and-reopenings.md) rejects it explicitly and names the steady state instead. The five gated deliverables are `architecture.md`, `execution-topology.md`, `floor.md`, `governance/threat-model.md` and `handover.md`.

| Phase | Output | Done when |
|---|---|---|
| 1. Frame | `framing.md` | Sponsor validates the observable success criterion and the floor scope |
| 2. Architect | `architecture.md` + ADRs | Boundaries decided, stack still open |
| 3. Ship the floor | Running system + `floor.md` | First measured proof against the criterion, on real cases |
| 4. Iterate on evidence | Increments + ADRs | Every addition traced to an objective trigger |
| 5. Govern & evaluate | Threat model, rubric, observability | Instrumented from day zero, never retrofitted |
| 6. Hand over | Handover kit | The team redoes a task autonomously — demonstrated, not declared |

Phase 5 is transverse: it starts at day zero, not after the incident.

## What makes it different

Three things, and a code-level competitive check (July 2026) confirmed no other scaffold pairs them: a **rule-level gate with verified, sealed evidence**, a **gated hand-over**, and a **published, deterministic OSCAL mapping**. Each exists somewhere in isolation; the combination is runward's ground. The rest of this section is those three and the invariants under them.

- **The gate you own — deterministic and zero-LLM.** `runward check --strict` is a non-probabilistic, operator-owned exit-code gate: it cannot be jailbroken by injection (no model in the gate path) and reruns byte-for-byte. Every competitor's *code* check is judged by the model; this one does not depend on an LLM to pass. (Two 2026 signals back the stance: FedRAMP RFC-0024 forbids GenAI-produced factual evidence, and the Delve affair showed why AI-produced audit evidence is not trusted.)
- **The gate verifies the evidence, not just the row.** A pointer must resolve to real, non-empty content; a symbol or test name must actually be there; a rule can declare the shape its evidence must contain (`signature:` — the founding cited-not-applied incident is now caught deterministically); a stale pointer fails the gate; a sealed gate (`--freeze`) makes later erosion loud. Still bytes, never judgment — and never a model.
- **The verdict travels, and it re-checks on the repo plus the runward version that wrote it.** `check --attest` emits the verdict as an unsigned in-toto Statement bound to the mission state (`runward/` and the evidence it cites, or, with `--whole-tree`, every file the project delivers as well); months later `runward verify` re-derives every field, offline — no service, no trust root, no key — and an attestation another runward build produced is sent back to that build, with the command, never mistaken for forgery. `bundle` binds the delivery artifacts (attestation, seal, OSCAL, SBOM) into one provenance an assessor re-hashes with standard in-toto tooling. And the gate's cost follows what you cite, never your repo, with one stated exception: under a pinned analysis policy (ADR-0118, the default of a new mission) `check --strict` also reads the delivered source, so that part follows the size of the code it reads, never the dependencies or build output. `npm run bench` measures both on your machine — burying the same mission under 10,000 uncited files leaves `check --strict` flat with the analyzers off, and prints what reading them costs with the analyzers on.
- **runward gates itself.** This repository carries its own `runward/` mission, and CI requires `runward check --strict` green on runward's own code — including under network isolation. The release follows the same split: a pushed tag prepares a draft, the maintainer publishes it from their own session ([ADR-0085](https://github.com/stranxik/runward/blob/main/docs/adr/ADR-0085-the-release-chain-publishes-a-draft-first-then-makes-it-immutable.md)), and everything downstream is deterministic machinery — OIDC trusted publishing with no long-lived token, SLSA provenance, an attested CycloneDX SBOM. Who does the work, said plainly: coding agents write and merge most changes, today under the maintainer's account, and runward has one accountable person, the maintainer. So agent ratifications and forge approvals on this repository are disclosed throughput, not independent approval; it is not a DORA change-approval control ([ADR-0088](https://github.com/stranxik/runward/blob/main/docs/adr/ADR-0088-runwards-own-delivery-runs-under-a-delegation-charter-the-gate-reads.md)). Its own mission runs in the `machine+critical` assurance mode ([ADR-0090](https://github.com/stranxik/runward/blob/main/docs/adr/ADR-0090-a-mission-chooses-its-assurance-mode-machine-is-a-first-class-choice-honest-only-on-a-named-floor.md)): the maintainer approves the verdict path and the trust roots before merge, every other delegated act rests on machine controls, and `check --json` (`delegation.assurance`) and `report --format md` state the mode as degraded until its machine floor is in force; the terminal output of `check` does not print that line yet. The regulated tier is exercised by the tests, the attack corpus and the example missions, not by runward's own lock. The deterministic executes; the human sets the policy and answers for every crossing. The gate's discipline is demonstrated, not claimed; the human side is only declared, and says so: "delegation: declared, not proved — the maintainer's credential is within agent reach".
- **Audit-ready evidence, in a published format.** Every CRITICAL/HIGH craft rule is ruled on against OWASP ASI (Top 10 for Agentic Applications) — mapped to its categories, or declaring in writing why it has none (a rule about hexagonal layering or cost ratios has no honest ASI category, and a forced mapping would report coverage that does not exist; ADR-0009 amendment, guarded by a test). So the conformance manifest reads as supporting evidence and exports as a machine-readable OSCAL pack. The decision → ADR → manifest → OSCAL chain is a **versioned, citable mini-spec** ([`docs/spec/runward-oscal-mapping.md`](https://github.com/stranxik/runward/blob/main/docs/spec/runward-oscal-mapping.md)) anyone can reproduce or critique — the reference implementation of gate-level agentic-delivery evidence, not a black box. Security-only by default; it maps to your regime when you need one — ISO/IEC 42001 (global), NIST AI RMF (US), or the EU AI Act technical documentation (art. 11 / Annex IV) (EU) — see [`docs/compliance/`](https://github.com/stranxik/runward/blob/main/docs/compliance/). An input to that work — never a conformity assessment, never a claim to certify. For a regulated procurement / TPRM review — what applies, what is moot because runward is **local with no data flow**, the supply-chain evidence (OIDC provenance + an attested CycloneDX **SBOM** on every release), the OpenSSF OSPS Baseline alignment, the licence framing and the honest limits — see [`docs/compliance/regulated-adoption.md`](https://github.com/stranxik/runward/blob/main/docs/compliance/regulated-adoption.md) ([ADR-0031](https://github.com/stranxik/runward/blob/main/docs/adr/ADR-0031-sovereign-engineering-evidence-for-regulated-environments.md)).
- **Never a runtime.** Runward writes nothing into `.git/`, installs nothing, and runs nothing of yours **unless you ask it to**: `check --hooks` executes the commands your own `runward/hooks.json` names, and nothing else in the tool runs a command of yours. The only other subprocess is `git`, read-only: `characterize` reads the history it inventories, and `doctor` asks `git --version`. Neither is in the verdict path. It is opt-in, it is yours, and the run prints what it ran (`Hooks · before — N ok`); a clone that does not pass the flag runs nothing at all. Otherwise it frames, gates and hands off. Your runtime and model are swappable adapters behind a port; the thing you depend on is never Runward.
- **Floor, not MVP deck.** The floor is the smallest *running* system that proves value on real traffic. A presentation is not a floor.
- **Evolution on evidence.** Multi-agent, long-term memory, microservices, a bigger model: each has a sober default and an explicit trigger. No trigger, no complexity. Every switch is an ADR.
- **Security by architecture, not detection.** Prompt injection is constrained structurally (lethal trifecta, 2-of-3 rule), not filtered heuristically.
- **Craft rules, not vibes.** 64 engineering craft rules ship with the mission (memory scoring, tiered retrieval, event sourcing, request-id propagation, multi-provider fallback, cost routing, post-turn pipelines, prompt-injection defenses…) — your agent applies them, `runward check` will not invent them. Code examples follow the reference-stack default (a single language in the core — TypeScript by default, an adapter decision like any other: see the decision matrix). The patterns are the contract; the language is the adapter.
- **One accountable operator, not a simulated team.** One human owns every gate while the agent executes the workflows — see [the operator role](https://github.com/stranxik/runward/blob/main/docs/operator-role.md).
- **Hand-over gated on proof, not a folder.** The mission ends when the receiving team redoes a real task without you — and that succession is a gated deliverable (`handover.md`, four handover rules), verified like every other phase. Only one other scaffold (Spec Kitty) carries the mission past tested code — and its acceptance verdict is an AI review; runward's succession check is plain code, and its evidence exports as standardized OSCAL, not bespoke YAML.

## The reference floor

`floor-ts/` is a clonable scaffold that implements the Runward defaults: hexagonal core, the model behind a port (a port: a stable contract behind which implementations swap — here a deterministic echo adapter by default, zero keys, zero network), provider profiles keyed on base URL, middleware chain (logging, access, cost cap, approval), day-zero cost ceiling, secrets redaction, per-call prompt provenance (a SHA-256 of every prompt), suspend-and-rehydrate on human approval, full test pyramid and an evaluation harness. It is expressed in TypeScript because it implements the reference-stack defaults — one language in the core, and which one is an adapter decision like any other. The durable part is what it demonstrates: the ports, the contracts, the middleware chain, the deterministic guard. Port them to your language and the architecture survives. Its README maps each principle to the exact file that implements it. Start a floor by cloning it, not from a blank page.

## Relationship to the canon

Runward is the tooling of the doctrine **“Designing and Running Agentic Systems”** (Thibault Souris, 2026) — a 60-page architecture reference, published separately under CC BY-ND 4.0 in [its own repository](https://github.com/stranxik/designing-and-running-agentic-systems). The doctrine is the canon: read it for the *why*. Runward is MIT: fork it, adapt it, contribute. See [NOTICE.md](https://github.com/stranxik/runward/blob/main/NOTICE.md).

Read the doctrine: [Concevoir et exécuter des systèmes agentiques (FR)](https://github.com/stranxik/designing-and-running-agentic-systems/blob/main/Concevoir-et-executer-des-systemes-agentiques-2026.pdf) · [Designing and Running Agentic Systems (EN)](https://github.com/stranxik/designing-and-running-agentic-systems/blob/main/Designing-and-Running-Agentic-Systems-2026.pdf)

## Supported tools

Two vendor-neutral files are **always written**, so the method works on any agent with no profile at all: `AGENTS.md` (the standard charter read by Codex, Cursor, Copilot, Windsurf, Cline, Zed, Amp, opencode, Junie, Warp and more), and the **phase skills** at `.agents/skills/runward-<phase>/SKILL.md` — the converged `SKILL.md` seam read by 14+ harnesses, which surface each build phase's craft rules *by relevance* at the point of action (subordinate to the gate: a skill loaded but not applied still fails `check --strict`).

Tool profiles (`--tools`) add harness-specific wiring on top: **Claude Code** (`/rw-*` commands + `.claude/skills/`), **Cursor**, **GitHub Copilot**, **Gemini CLI**, **Windsurf** (charter files), **Continue.dev** (`.continue/rules/`), **JetBrains Junie** and **Trae** (`.<harness>/skills/`), and **Kiro** (`.kiro/steering/`, relevance-loaded). The mission structure itself is plain markdown in your repo. More profiles welcome (see [ROADMAP.md](ROADMAP.md)).

## License

MIT © Thibault Souris. The doctrine text is licensed separately (CC BY-ND 4.0) and is **not** included in this repository.
