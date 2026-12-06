# landbump — spec

> Dependabot bumps the version. **landbump lands it.**

landbump is an upgrade agent. You give it a dependency and a target version. It reads
what changed between the two versions, fixes your code, runs your checks until they
pass, and opens **one** pull request that explains every change it made and every
change it could not make.

It is open source (MIT), runs on your machine or in your CI, and uses your own
Anthropic API key. Nothing is sent anywhere else.

Status of this document: **Phase 1 — for approval.** Nothing here is built yet.
Numbers in the benchmark are placeholders until they are measured (see §8).

---

## 1. The problems it solves

### 1.1 The bump PR goes red, and rots

*Scenario.* Dependabot opens "Bump react from 18.3.1 to 19.0.0". CI goes red:
`forwardRef` warnings, a removed `ReactDOM.render`, three type errors in tests.
Nobody has an afternoon free, so the PR sits. A month later Dependabot rebases it;
it is still red. After four months it has 14 rebases, conflicts with everything,
and someone closes it with "will do this properly later".

*What landbump does.* It takes over that exact PR (or the same upgrade from
scratch), fixes the code, and pushes until CI is green.

### 1.2 Majors pile up until an upgrade is a project

*Scenario.* The team skipped Next 13→14 because it was "only a few changes", then
14→15 because 13→14 was still pending. Now the app is two majors behind, the
migration guides contradict each other, and the upgrade is a two-sprint epic with
a ticket number and a risk review.

*What landbump does.* Runs each major as its own step, oldest first, on a branch.
Small steps that each go green are cheap; the pile never forms.

### 1.3 Hours spent reading changelogs and migration guides

*Scenario.* To bump ESLint 8→9 an engineer reads the release notes for 9.0,
the flat-config migration guide, three plugin READMEs and a GitHub discussion,
then works out which of the 40 listed changes touch this repo. Two hours of
reading for twenty lines of diff.

*What landbump does.* Collects every release note, changelog entry and migration
guide between the two versions, then keeps only the breaking changes that match
code in this repo — and cites them in the PR.

### 1.4 Codemods cover only part of a migration

*Scenario.* `npx types-react-codemod preset-19 ./src` fixes 80% of the type
errors. The remaining 20% — a HOC that relied on implicit `children`, a test
helper using the removed `act` import path, a ref callback that now returns a
cleanup — are left for a person, and the codemod does not say which ones.

*What landbump does.* Runs the official codemod first when one exists (it is
cheap and deterministic), then handles what is left, and tells you which part
was which.

### 1.5 Security fixes stuck behind breaking majors

*Scenario.* A high-severity advisory is fixed only in `express@5`. The team is
on 4.x. The fix is "upgrade", the upgrade is "breaking", so the advisory gets an
exception "until Q3" and the vulnerable version ships for another six months.

*What landbump does.* `landbump upgrade --fix-advisory GHSA-xxxx` finds the
smallest version that fixes the advisory and does that upgrade, breaking changes
included.

### 1.6 Nobody owns upgrades

*Scenario.* Upgrades are everyone's job, so they are nobody's. The person who
finally does one is the one who got blocked by it — usually at the worst moment.

*What landbump does.* Runs on a schedule in CI (weekly by default), picks the
oldest outstanding major, and opens a PR that is ready to review. A person still
owns the *decision*; nobody has to own the *labour*.

---

## 2. Who it is for, and what exists today

**For:** teams with a TypeScript/JavaScript codebase, a test suite they trust
enough to gate merges on, and a backlog of red or ignored dependency PRs.

| Tool | What it does well | Where it stops |
|---|---|---|
| **Dependabot** | Notices new versions and advisories; opens a bump PR. | Changes the lockfile and `package.json` only. A breaking change leaves a red PR. |
| **Renovate** | Same, with far better grouping, scheduling and config. | Same stop: it bumps, it does not migrate code. |
| **Codemods** (`react-codemod`, `@next/codemod`, `@eslint/migrate-config`…) | Deterministic, fast, exact for the patterns they cover. | Cover the common patterns only; no checks run; no explanation of what is left. |
| **Generic coding agents** (Claude Code, Copilot agent, Devin…) | Can do the whole thing with a good human prompt. | Not specialised: no changelog collection, no upgrade plan, no guard against weakening tests, no "one PR per upgrade" contract, and someone has to drive each one. |

**The gap, honestly:** nothing today takes a *bump* to a *green, explained PR*
on its own, with guard rails a reviewer can trust. landbump is that narrow
thing. It does not replace Renovate or Dependabot — it finishes their PRs.
And it is not magic: a major with a large behavioural change (not an API
change) can still need a person, and landbump says so instead of guessing.

---

## 3. How it works

```
 detect ─▶ collect ─▶ locate ─▶ plan ─▶ edit ⇄ check ─▶ open PR
                                          (loop within budget)
```

### Step 1 — Detect the upgrade
Inputs, in order of precedence:
- explicit: `landbump upgrade react@19` (or `react` alone = latest major);
- from an advisory: `--fix-advisory GHSA-…` → smallest fixing version;
- from a bot PR: `landbump takeover <pr-url>` reads the bump from the PR;
- scheduled: `landbump next` picks the oldest outstanding major in `package.json`.

It reads the lockfile to know the *installed* version, not just the range.
If the jump spans several majors it plans them as separate stages (18→19 is one
stage; 13→15 is two).

### Step 2 — Collect what changed
For every version between *from* (exclusive) and *to* (inclusive):
- GitHub release notes for the package's repository;
- `CHANGELOG.md` sections for those versions;
- the migration guide, from a curated registry of known guide URLs for popular
  packages (shipped in the repo, community-editable), else links found in the
  release notes;
- the official codemod, if the registry lists one.

Everything is cached on disk (`.landbump/cache/`) keyed by package + version, so a
re-run costs nothing. Network access in this step is limited to `registry.npmjs.org`,
`api.github.com`, `raw.githubusercontent.com` and the guide hosts in the registry.

The model turns this into a list of **breaking changes**, each with an id
(`BC-1`, `BC-2`…), a one-line description, the source URL, and a search pattern
(the API names it affects).

### Step 3 — Find the affected call sites
Deterministic, no model: for each breaking change, search the repo (ripgrep over
tracked files, honouring `.gitignore`) for its patterns, then confirm with the
TypeScript compiler API where it helps (e.g. "is this `render` the one imported from
`react-dom`?"). Output: breaking change → list of `file:line`. A breaking change with
no call sites is marked *does not apply* and skipped — and still listed in the PR, so
the reviewer sees it was checked.

### Step 4 — Plan
The model writes a short plan: the order of steps (codemod first, then
configuration, then source, then tests), which breaking change each step answers,
and what it expects to break. The plan is printed before any edit, and with
`--dry-run` the run stops here.

### Step 5 — Edit in small steps
One step at a time. After each step the agent runs the cheapest check (typecheck)
before moving on, so an error points at the step that caused it. Each step
becomes **one commit** on the branch, its message naming the breaking change:
`fix(BC-3): replace ReactDOM.render with createRoot`.

### Step 6 — Run the checks, loop on failures
The checks are the repo's own, detected from `package.json` scripts and
overridable in config: `install`, `typecheck`, `lint`, `test` (and optionally
`build`). On failure the agent reads the failing output, fixes, and re-runs —
until everything passes or the budget is spent (§5.4). A failure that existed
*before* the upgrade (checked on a clean baseline run first) is not the agent's
to fix and is reported as pre-existing.

### Step 7 — Open ONE pull request
The PR description has:
1. a one-paragraph summary and the result line (`✓ typecheck · ✓ lint · ✓ 312 tests`);
2. a table: **breaking change → what changed in this repo → files → commit**;
3. **what it could not do**, each with the reason and a suggested next step;
4. what it checked that did not apply;
5. cost, turns and duration of the run;
6. links to every source it used.

If the run did not reach green, the PR opens **as a draft**, titled
`[needs a person] Upgrade X`, with the remaining failures at the top. It never
opens a green-looking PR that is not green.

---

## 4. Where it runs

### 4.1 CLI
```
npx landbump upgrade react@19            # branch + commits + PR
npx landbump upgrade react@19 --dry-run  # plan only, no edits
npx landbump upgrade react@19 --local    # edits on a branch, no push, no PR
npx landbump takeover <pr-url>           # finish a red Dependabot/Renovate PR
npx landbump next                        # oldest outstanding major
npx landbump init                        # writes landbump.config.json + the workflow
```
Needs `ANTHROPIC_API_KEY` (or an `ant auth login` profile) and, to open PRs,
`gh` logged in or `GITHUB_TOKEN`.

### 4.2 GitHub Action
```yaml
- uses: ktaleb/landbump@v1
  with:
    anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
    mode: takeover          # or: next | upgrade
    max-cost-usd: 5
```
Triggers we document: weekly schedule (`next`), a red check on a PR whose author
is `dependabot[bot]` or `renovate[bot]` (`takeover`), and manual dispatch.

### 4.3 Taking over red bot PRs
`takeover` checks out the bot's branch, keeps its version bump commit, adds the
agent's commits on top, and pushes to **the same branch**, then comments on the
PR with the explanation. If the bot later rebases the branch, landbump re-runs
on the next red check. It only takes over PRs authored by the two bots above,
or by a user listed in config.

---

## 5. Safety

### 5.1 Pull requests only
It never pushes to the default branch, never force-pushes to a branch it did not
create, and never merges. A push target equal to the default branch is refused
in code, before git is called.

### 5.2 Allowed commands, limited network
The agent does **not** get a shell. It gets a small set of tools: read a file,
search, edit a file, and *run one named check* (`install`, `typecheck`, `lint`,
`test`, `build`, `codemod`). Each named check maps to a command from the config
file, which a person wrote. So the model can choose *which* check to run, never
*what* runs. Checks run with a stripped environment (no API keys, no tokens) and,
where the OS supports it (Linux CI), without network except the npm registry for
`install`.

Edits are limited to tracked files inside the repo; `.github/`, `.git/`,
`landbump.config.json` and lockfiles (changed only by `install`) are off-limits.

### 5.3 It never weakens a test to make it pass
A separate check — **the test guard**, deterministic code, not the model — compares
the branch to the base and fails the run if the agent:
- deleted a test file, or a `test`/`it`/`describe` block;
- added `.skip`, `.only`, `xit`, `xdescribe`, `test.todo`, or an `--passWithNoTests` flag;
- removed or loosened an assertion (`expect` count went down in a test, a
  `toEqual` became `toBeDefined`, a matcher was negated);
- changed snapshot files without a matching source change, or
- reduced the number of tests the runner reports.

Test files *may* change — APIs in tests break too — but every change to a test
file is listed in the PR under its own heading, and the guard's verdict is
printed in the result line. The guard also runs as its own Action step, so a
reviewer can see it ran.

### 5.4 Budgets
- **Cost:** `maxCostUsd` (default $5), counted from the API's reported token usage
  at published prices. The run stops before the call that would cross it.
- **Turns:** `maxTurns` (default 60 model calls).
- **Check runs:** `maxCheckRuns` (default 25).
- **Wall clock:** `timeoutMinutes` (default 30).

Reaching a budget is not a crash: the run stops cleanly and opens the draft PR
described in §3 step 7, with what it got done.

### 5.5 Dry run
`--dry-run` runs steps 1–4 and prints the breaking changes, the call sites and the
plan, with an estimated cost range. No edits, no branch, no PR.

---

## 6. Model use

- **Key:** the user's own Anthropic API key (`ANTHROPIC_API_KEY`), or an `ant auth
  login` profile. landbump has no server and sees nothing.
- **SDK:** the official `@anthropic-ai/sdk`, Messages API, with our own tool loop.
  *Why not the Claude Agent SDK or Managed Agents:* both give the model a general
  shell and file system. landbump's safety rests on the model having **only** the
  four narrow tools in §5.2, so the allowlist is the shape of the tool set, not a
  rule the model is asked to follow. It must also run inside the user's checkout
  and CI with their private registry and their test runner, which a hosted sandbox
  does not have.
- **Model:** `claude-opus-5-5` for planning and editing (current Opus; the most
  capable model at Opus price), adaptive thinking, `effort: "high"` for plan and
  edits. Configurable with `--model`.
- **Refusals:** `fallbacks: "default"` (server-side fallback beta), and the run
  checks `stop_reason` before reading a response.
- **Cost control:** prompt caching on the system prompt, tool definitions and the
  collected release notes (stable across the whole loop); the task-budget beta so
  the model paces itself against `maxCostUsd`; the hard stop in §5.4 on top.
- Streaming for every request (long outputs, no HTTP timeouts).

---

## 7. Scope of v1

- **Ecosystem:** npm / pnpm / yarn, TypeScript and JavaScript projects.
- **Upgrades:** major versions first (that is where the pain is). Minors and patches
  work too but are not what we measure.
- **Repo shape:** single package (one `package.json` at the root). Monorepos later.
- **Git host:** GitHub (PRs via the REST API or `gh`).

---

## 8. The benchmark

A success rate is only worth publishing if anyone can re-run it.

- `bench/` holds one **pinned sample repo per upgrade**: a small but real app
  (a few dozen files, a real test suite) at the *old* version, with a commit hash.
- `npm run bench -- <case>` runs landbump on a fresh copy and records: reached
  green (yes/no), test-guard verdict, checks run, turns, cost, minutes.
- A case **passes** only if install, typecheck, lint and tests are green, the test
  guard passes, and the test count is not lower than at the start.
- Results are written to `bench/results/<date>.json` and the README table is
  generated from the latest file — never typed by hand.

Upgrades in v1:

| Case | Why it is in the set |
|---|---|
| React 18 → 19 | Removed APIs, ref and type changes, a codemod that covers part. |
| Next 14 → 15 | Async request APIs, caching defaults, config changes. |
| ESLint 8 → 9 | Flat config: the whole config file changes shape. |
| Jest → Vitest | Not a version bump — a tool swap; tests every assertion API. |
| Express 4 → 5 | Path syntax, removed methods, promise error handling. |
| TypeScript 5.x → latest | Stricter checks surface real type errors. |
| Tailwind 3 → 4 | Config moves to CSS; class renames. |

Phase 2 measures at least three of these for real; the rest are listed as
"not yet measured", not given a number.

---

## 9. Later

- Python (`pip`/`uv`/`poetry`), then Go and Rust.
- Monorepo mode: one upgrade across workspaces, one PR, per-package results.
- Batching: several related upgrades (e.g. `@types/react` with `react`) as one stage.
- A hosted GitHub App for teams that do not want to run it in their own CI.
- A public leaderboard of benchmark runs per model.

---

## 10. What "done" looks like for v1

- `npx landbump upgrade <pkg>@<v>` works end to end on a sample repo and opens a
  green PR.
- The Action works in `takeover` and `next` modes.
- The test guard has its own unit tests, including each weakening it must catch.
- The benchmark has real, re-runnable results for at least three cases.
- README, landing page, demo GIF from a real run, CONTRIBUTING, MIT LICENSE, issue
  templates, CI for the repo itself.
