import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { loadConfig, readPackageJson, addCommand, type Config, type CheckName } from './config.js';
import { BudgetMeter, BudgetExceeded } from './budget.js';
import { RunLog, dotted } from './log.js';
import { allowHosts, setCacheDir } from './collect/fetch.js';
import { packageInfo, resolveTarget, majorsCrossed, type PackageInfo } from './collect/npm.js';
import { collectSources } from './collect/index.js';
import { guideFor, registryHosts, type Codemod } from './collect/registry.js';
import { extractBreakingChanges, type BreakingChange } from './agent/extract.js';
import { locate, type Hit } from './agent/locate.js';
import { makePlan, type PlanStep } from './agent/plan.js';
import { EditSession } from './agent/loop.js';
import { ModelStopped, type ModelOptions } from './agent/model.js';
import { toolDefinitions, type ToolContext } from './tools/index.js';
import { applyDependencies } from './tools/deps.js';
import { runCheck, configuredChecks, type CheckResult } from './tools/run-check.js';
import { runTestGuard } from './guard/test-guard.js';
import { git, tryGit, repoRoot, headSha, isClean, createBranch, commitAll, defaultBranch, remoteSlug, filesInCommit, gitFingerprint, assertGitUnchanged, takePushCredentials, pushConfig } from './git/repo.js';
import { makeGuards, TEST_RUNNERS } from './tools/files.js';
import { pushBranch } from './git/push.js';
import { prBody, prTitle } from './pr/write.js';
import { getPullRequest, parsePrUrl, parseBotTitle, bumpedDependencies, mainBump } from './pr/github.js';
import { publish } from './pr/open.js';
import { advisoryTarget } from './collect/advisory.js';
import { checkEnv } from './sandbox/env.js';
import { execShell, formatDuration, formatUsd, majorOf, compareSemver } from './util.js';
import { VERSION } from './version.js';
import type { RunResult, StepRecord, CheckLine } from './types.js';

export interface RunOptions {
  cwd: string;
  spec?: string; // "react@19"
  takeoverUrl?: string;
  advisory?: string;
  /** Workflow file to dispatch after pushing (pushes with a workflow token start no CI). */
  ciWorkflow?: string;
  dryRun?: boolean;
  local?: boolean;
  quiet?: boolean;
  config?: Partial<Config>;
  mode?: RunResult['mode'];
}

export async function upgrade(opts: RunOptions): Promise<RunResult> {
  const root = await repoRoot(opts.cwd);
  // The push token comes out of .git/config before any of the project's code runs.
  const restoreCredentials = await takePushCredentials(root);
  try {
    return await runUpgrade(opts, root, await gitFingerprint(root));
  } finally {
    await restoreCredentials();
  }
}

async function runUpgrade(opts: RunOptions, root: string, gitPrint: string): Promise<RunResult> {
  /** Every commit checks git's config first, and refuses files nobody may change (CI, secrets, VCS). */
  const guards = makeGuards(loadConfig(root, opts.config ?? {}).protectedPaths);
  const commit = async (message: string) => {
    await assertGitUnchanged(root, gitPrint);
    return commitAll(root, message, (p) => guards.committable(p));
  };
  const config = loadConfig(root, opts.config ?? {});
  const log = new RunLog(opts.quiet);
  const meter = new BudgetMeter(config.budget);
  const id = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '-' + randomBytes(3).toString('hex');
  const runDir = join(root, '.landbump', 'runs', id);
  mkdirSync(runDir, { recursive: true });
  ensureIgnored(root);
  setCacheDir(join(root, '.landbump', 'cache'));
  allowHosts(registryHosts());
  const modelOpts: ModelOptions = { model: config.model, effort: config.effort, meter };

  // ── Detect ───────────────────────────────────────────────────────────────
  let pkg: string;
  let wanted: string | undefined;
  let takeover: Awaited<ReturnType<typeof getPullRequest>> | undefined;
  let takeoverRef: ReturnType<typeof parsePrUrl> | undefined;
  let advisory: RunResult['advisory'];
  if (opts.takeoverUrl) {
    takeoverRef = parsePrUrl(opts.takeoverUrl);
    takeover = await getPullRequest(takeoverRef.owner, takeoverRef.repo, takeoverRef.number);
    if (!config.takeoverAuthors.includes(takeover.user.login)) throw new Error(`Refusing to take over a PR by ${takeover.user.login}; landbump only finishes PRs by ${config.takeoverAuthors.join(', ')}.`);
    if (takeover.head.repo?.full_name !== takeover.base.repo.full_name) throw new Error('Refusing to take over a PR from a fork.');
    if (takeover.state !== 'open') throw new Error('That PR is not open.');
    let parsed = parseBotTitle(takeover.title);
    if (!parsed?.to) {
      // No versions in the title: read what the PR changed in package.json.
      await git(root, ['fetch', '--quiet', 'origin', takeover.head.ref, takeover.base.ref], undefined, pushConfig());
      const side = async (ref: string) => JSON.parse((await tryGit(root, ['show', `origin/${ref}:package.json`])) ?? '{}');
      const main = mainBump(takeover.title, bumpedDependencies(await side(takeover.base.ref), await side(takeover.head.ref)));
      if (main) parsed = { pkg: main.pkg, to: main.to.replace(/^[\^~>=v\s]+/, '') };
    }
    if (!parsed) throw new Error(`Cannot tell which package the PR bumps: "${takeover.title}"`);
    pkg = parsed.pkg;
    wanted = parsed.to;
  } else if (opts.advisory) {
    const adv = await advisoryTarget(opts.cwd, opts.advisory);
    advisory = { ghsa: adv.ghsa, url: adv.url, severity: adv.severity, summary: adv.summary };
    pkg = adv.pkg;
    wanted = adv.fixedIn;
  } else {
    if (!opts.spec) throw new Error('Name a package, for example: landbump upgrade react@19');
    const at = opts.spec.lastIndexOf('@');
    pkg = at > 0 ? opts.spec.slice(0, at) : opts.spec;
    wanted = at > 0 ? opts.spec.slice(at + 1) : undefined;
  }

  if (!opts.dryRun && !(await isClean(root))) throw new Error('The working tree has uncommitted changes. Commit or stash them first.');

  const base = takeover ? takeover.base.ref : await defaultBranch(root);
  const startBranch = (await tryGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']))?.trim() ?? base;
  const info = await packageInfo(pkg);
  const from = takeover ? await versionOnRef(root, pkg, `origin/${base}`, info) : currentVersion(root, pkg, info);
  const to = resolveTarget(info, wanted);
  if (compareSemver(to, from) <= 0) throw new Error(`${pkg} is already at ${from}; nothing to upgrade to (${to}).`);
  const isDev = !!readPackageJson(root).devDependencies?.[pkg];
  const checks = configuredChecks(config);

  log.cmd(`$ npx landbump ${takeover ? `takeover ${opts.takeoverUrl}` : advisory ? `upgrade --fix-advisory ${opts.advisory}` : `upgrade ${opts.spec}`}${opts.dryRun ? ' --dry-run' : ''}`);
  log.blank();
  log.head(`◆ landbump ${VERSION} · ${pkg} ${from} → ${to} · budget ${formatUsd(config.budget.maxCostUsd)}`);

  const result: RunResult = {
    id, version: VERSION, pkg, from, to, mode: opts.mode ?? (takeover ? 'takeover' : 'upgrade'), repo: (await remoteSlug(root).then((s) => s && `${s.owner}/${s.repo}`)) ?? root,
    branch: takeover ? takeover.head.ref : branchName(pkg, to), base, model: config.model, budget: config.budget, green: false,
    breakingChanges: [], plan: [], steps: [], fixes: [], checks: [], preExistingFailures: [], typeErrorTrend: [], sources: [], missingGuides: [],
    costUsd: 0, turns: 0, checkRuns: 0, ms: 0, draft: true, events: log.events, advisory,
  };
  const finish = () => {
    result.costUsd = meter.costUsd;
    result.turns = meter.turns;
    result.checkRuns = meter.checkRuns;
    result.ms = meter.elapsedMs();
    writeFileSync(join(runDir, 'run.json'), JSON.stringify(result, null, 2));
    return result;
  };

  // ── Collect ──────────────────────────────────────────────────────────────
  let t = Date.now();
  const sources = await collectSources(info, from, to);
  const codemods: Codemod[] = majorsCrossed(from, to).flatMap((m) => guideFor(pkg, m)?.codemods ?? []);
  for (const m of majorsCrossed(from, to)) for (const g of guideFor(pkg, m)?.guides ?? []) if (!sources.some((s) => s.url === g)) result.missingGuides.push(g);
  result.sources = sources.map(({ title, url, kind }) => ({ title, url, kind }));
  const notes = sources.filter((s) => s.kind !== 'guide').length;
  const guides = sources.filter((s) => s.kind === 'guide').length;
  log.ok(pad(`Collected ${notes} release note${notes === 1 ? '' : 's'}, ${guides} migration guide${guides === 1 ? '' : 's'}${codemods.length ? `, ${codemods.length} codemod${codemods.length === 1 ? '' : 's'}` : ''}`, secs(t)));
  if (sources.length === 0) {
    log.bad('No release notes or guide could be read; landbump will not guess.');
    result.stoppedBy = 'no sources';
    return finish();
  }

  let bcs: BreakingChange[] = [];
  let plan: PlanStep[] = [];
  try {
    // ── Extract + locate ───────────────────────────────────────────────────
    t = Date.now();
    bcs = await extractBreakingChanges(modelOpts, pkg, from, to, sources);
    const hits = new Map<string, Hit[]>();
    for (const bc of bcs) hits.set(bc.id, await locate(root, bc));
    result.breakingChanges = bcs;

    // ── Plan ───────────────────────────────────────────────────────────────
    plan = await makePlan(modelOpts, pkg, from, to, bcs, hits);
    result.plan = plan;
    const change = plan.filter((p) => p.action === 'change');
    const sites = change.reduce((n, p) => n + (hits.get(p.bc)?.length ?? 0), 0);
    log.ok(pad(`${bcs.length} breaking changes · ${change.length} apply here · ${sites} call sites`, secs(t)));
    log.blank();
    log.head('● Plan');
    change.forEach((p, i) => {
      const bc = bcs.find((b) => b.id === p.bc)!;
      log.plan(`  ${String(i + 1).padEnd(2)} ${p.bc.padEnd(8)} ${trim(bc.title, 38).padEnd(38)} ${p.files.length} file${p.files.length === 1 ? '' : 's'}`);
    });
    if (change.length === 0) log.plan('  (nothing in this project is affected)');
    writeFileSync(join(runDir, 'plan.json'), JSON.stringify({ breakingChanges: bcs, plan, hits: Object.fromEntries(hits) }, null, 2));

    if (opts.dryRun) {
      log.blank();
      log.dim(`  dry run: nothing changed. Plan saved to .landbump/runs/${id}/plan.json · ${formatUsd(meter.costUsd)}`);
      result.stoppedBy = 'dry run';
      return finish();
    }

    // ── Baseline ───────────────────────────────────────────────────────────
    log.blank();
    if (takeover) {
      await git(root, ['fetch', '--quiet', 'origin', takeover.head.ref, base], undefined, pushConfig());
      await git(root, ['switch', '--quiet', '--detach', `origin/${base}`]);
    }
    const baseline = new Map<CheckName, CheckResult>();
    for (const c of checks) baseline.set(c, await runCheck(c, root, config, meter));
    result.preExistingFailures = checks.filter((c) => !baseline.get(c)!.ok);
    const baseSha = await headSha(root);
    log.dim(`  baseline on ${base}: ${checks.map((c) => `${baseline.get(c)!.ok ? '✓' : '✗'} ${c}`).join('  ')}`);

    // ── Branch + bump ──────────────────────────────────────────────────────
    if (takeover) {
      await git(root, ['switch', '--quiet', '--no-track', '-C', takeover.head.ref, `origin/${takeover.head.ref}`]);
      if (config.checks.install) await runCheck('install', root, config, meter);
    } else {
      await createBranch(root, result.branch);
    }
    const bumps = companionBumps(root, pkg, to, takeover ? undefined : `^${to}`, isDev);
    // All together, in one install: peer ranges tie these packages to each other.
    let bumpOk = true;
    if (bumps.length) {
      const r = await applyDependencies(root, config, bumps.map(({ name, version, dev }) => ({ name, version, dev })));
      bumpOk = r.code === 0;
      log.dim(`    set ${bumps.map((b) => b.spec).join(' ')} → ${bumpOk ? 'ok' : 'failed'}`);
    }
    const bumpSha = await commit(`chore(deps): upgrade ${pkg} ${from} → ${to}\n\n${bumps.map((b) => b.spec).join('\n')}\n\nlandbump ${VERSION}`);

    // ── Edit, one breaking change per commit ───────────────────────────────
    const ctx: ToolContext = { cwd: root, config, meter, log, codemods, checkResults: [], filesTouched: new Set(), codemodsRun: [], upgradingTestRunner: TEST_RUNNERS.includes(pkg) };
    const session = new EditSession(ctx, modelOpts, systemPrompt(pkg, from, to, bcs, plan, config, bumpOk, bumps.map((b) => b.spec)), toolDefinitions(config, codemods));
    let lastTypecheck = '';
    const typeErrors = async () => {
      if (!config.checks.typecheck) return undefined;
      const r = await runCheck('typecheck', root, config, meter);
      lastTypecheck = r.ok ? '' : r.output;
      return r.ok ? 0 : (r.typeErrors ?? 1);
    };
    const startErrors = await typeErrors();
    if (startErrors !== undefined) result.typeErrorTrend.push(startErrors);
    // The compiler's view after the bump: the search found the call sites, this confirms them.
    const compilerNote = lastTypecheck ? `\n\nAfter the version bump, typecheck reports (the whole list, for every step):\n${lastTypecheck.slice(0, 8000)}` : '';

    if (!bumpOk) {
      const out = await session.runStep('The package manager could not install the new versions (see the bump list above). First make `install` pass — usually by bumping a companion package that pins the old major — then call step_done.');
      const sha = await commit(`fix(deps): make install pass with ${pkg} ${to}`);
      result.fixes.push({ summary: out.done ? out.summary : `Install still failing: ${out.reason}`, commit: sha });
    }

    for (const [i, p] of change.entries()) {
      const bc = bcs.find((b) => b.id === p.bc)!;
      ctx.filesTouched = new Set();
      ctx.codemodsRun = [];
      const instruction = `Step ${i + 1}/${change.length}: ${p.bc} — ${bc.title}\n\n${bc.summary}\n\nHow to fix: ${bc.howToFix}\n\nIn this project: ${p.reason}\nApproach: ${p.approach}\nFiles: ${p.files.join(', ') || '(find them)'}${i === 0 ? compilerNote : ''}\n\nMake this change only. Then call step_done.`;
      const out = await session.runStep(instruction);
      const left = `▸ ${i + 1}/${change.length} ${p.bc}`;
      if (!out.done) {
        await discardChanges(root);
        log.bad(dotted(left, `not done: ${trim(out.reason, 40)}`));
        result.steps.push({ bc: p.bc, title: bc.title, status: 'failed', summary: out.reason, files: [] });
        continue;
      }
      const sha = await commit(`fix(${p.bc}): ${bc.title}\n\n${out.summary}\n\nSource: ${bc.sourceUrl}\nlandbump ${VERSION}`);
      const files = sha ? await filesInCommit(root, sha) : [];
      const errs = await typeErrors();
      if (errs !== undefined) result.typeErrorTrend.push(errs);
      const step: StepRecord = { bc: p.bc, title: bc.title, status: 'done', summary: out.summary, files, commit: sha, typeErrorsAfter: errs, codemods: [...ctx.codemodsRun] };
      result.steps.push(step);
      // Mid-upgrade, errors from steps not yet taken are expected: show the count falling.
      const prev = result.typeErrorTrend.at(-2);
      const errsLeft = (n: number) => `${n} error${n === 1 ? '' : 's'} left`;
      if (errs === undefined) log.step(dotted(left, '✓ done'));
      else if (errs === 0) log.step(dotted(left, '✓ typecheck'));
      else if (prev !== undefined && errs < prev) log.step(dotted(left, `✓ typecheck  ${prev} → ${errsLeft(errs)}`));
      else log.step(dotted(left, `· typecheck  ${errsLeft(errs)}`));
    }

    // ── Check, and fix until green or out of budget ────────────────────────
    let final = await runAll(checks, root, config, meter);
    for (let round = 1; round <= 3 && regressions(final, baseline).length; round++) {
      const failing = regressions(final, baseline);
      const report = failing.map((c) => `### ${c.name} (exit ${c.code})\n${c.output}`).join('\n\n');
      log.step(`        fixing ${failing.map((c) => c.name).join(', ')} (round ${round}) …`);
      const out = await session.runStep(`All planned steps are done. These checks fail now but passed before the upgrade:\n\n${report}\n\nFix the code so they pass. Do not delete, skip or loosen tests, and do not change check scripts. Use run_check to confirm, then call step_done.`);
      const sha = await commit(`fix: make ${failing.map((c) => c.name).join(', ')} pass on ${pkg} ${to}\n\n${out.done ? out.summary : out.reason}\n\nlandbump ${VERSION}`);
      if (sha) result.fixes.push({ summary: out.done ? out.summary : out.reason, commit: sha });
      final = await runAll(checks, root, config, meter);
      const errs = final.get('typecheck');
      if (errs) result.typeErrorTrend.push(errs.ok ? 0 : (errs.typeErrors ?? 1));
      if (!out.done) break;
    }

    result.checks = checks.map((c): CheckLine => ({
      name: c,
      before: baseline.get(c)!.ok ? 'pass' : 'fail',
      after: final.get(c)?.ok ? 'pass' : 'fail',
      passedBefore: baseline.get(c)!.passed,
      passedAfter: final.get(c)?.passed,
    }));
    const testLine = result.checks.find((c) => c.name === 'test');
    log.blank();
    emitChecks(log, result.checks);

    // ── Guard ──────────────────────────────────────────────────────────────
    const guard = await runTestGuard({ cwd: root, base: baseSha, testGlobs: config.testFiles, passedBefore: testLine?.passedBefore, passedAfter: testLine?.passedAfter, upgradingTestRunner: TEST_RUNNERS.includes(pkg) });
    result.guard = guard;
    if (guard.ok) log.ok(`test guard  ${guard.before.tests - Math.min(guard.before.tests, guard.after.tests)} removed · ${Math.max(0, guard.after.skipped - guard.before.skipped)} skipped · 0 assertions loosened`);
    else for (const f of guard.failures) log.bad(`test guard  ${f}`);

    result.green = regressions(final, baseline).length === 0 && guard.ok && result.steps.every((s) => s.status === 'done');
    void bumpSha;
  } catch (err) {
    if (err instanceof BudgetExceeded) {
      result.stoppedBy = err.message;
      log.bad(err.message);
    } else if (err instanceof ModelStopped) {
      result.stoppedBy = err.message;
      log.bad(err.message);
    } else {
      // Leave the repository usable, then report.
      await tryGit(root, ['switch', '--quiet', startBranch]);
      throw err;
    }
  }

  result.draft = !result.green;
  result.costUsd = meter.costUsd;
  result.turns = meter.turns;
  result.ms = meter.elapsedMs();

  // ── One PR ───────────────────────────────────────────────────────────────
  const title = prTitle(result);
  const body = prBody(result);
  writeFileSync(join(runDir, 'PR.md'), `# ${title}\n\n${body}\n`);
  const hasCommits = (await tryGit(root, ['rev-list', '--count', `${base}..HEAD`]))?.trim() !== '0';
  if (opts.local || !hasCommits) {
    log.land(`${opts.local ? 'Local run' : 'Nothing committed'}: PR text in .landbump/runs/${id}/PR.md · branch ${result.branch}`);
  } else {
    const slug = await remoteSlug(root);
    if (!slug) throw new Error('No GitHub remote named origin; use --local.');
    await assertGitUnchanged(root, gitPrint);
    await pushBranch(root, result.branch, base);
    const pr = await publish(slug, result, takeover ? { number: takeover.number, title: takeover.title, html_url: takeover.html_url } : undefined, opts.ciWorkflow);
    result.prUrl = pr.url;
    log.land(takeover ? `Pushed to ${takeover.head.ref} and reported on #${pr.number}` : `Opened #${pr.number}  ${title}`);
  }
  log.dim(`  ${formatUsd(meter.costUsd)} · ${meter.turns} turns · ${formatDuration(meter.elapsedMs())}`);
  return finish();
}

// ── helpers ────────────────────────────────────────────────────────────────

function emitChecks(log: RunLog, lines: CheckLine[]) {
  const text = lines.map((c) => `${c.after === 'pass' ? '✓' : '✗'} ${c.name}${c.name === 'test' && c.passedAfter !== undefined ? `  ${c.passedAfter} passed` : ''}`).join('  ');
  if (lines.every((c) => c.after === 'pass' || c.before === 'fail')) log.ok(text.replace(/^✓ /, ''));
  else log.bad(text.replace(/^✗ /, ''));
}

async function runAll(checks: CheckName[], root: string, config: Config, meter: BudgetMeter) {
  const out = new Map<CheckName, CheckResult>();
  for (const c of checks) out.set(c, await runCheck(c, root, config, meter));
  return out;
}

function regressions(now: Map<CheckName, CheckResult>, before: Map<CheckName, CheckResult>): CheckResult[] {
  return [...now.values()].filter((c) => !c.ok && before.get(c.name)?.ok);
}

async function discardChanges(root: string) {
  await git(root, ['reset', '--quiet', '--hard', 'HEAD']);
  await git(root, ['clean', '-fdq']); // untracked only; ignored files (node_modules) stay
}

function currentVersion(root: string, pkg: string, info: PackageInfo): string {
  const installed = join(root, 'node_modules', pkg, 'package.json');
  if (existsSync(installed)) return JSON.parse(readFileSync(installed, 'utf8')).version;
  const json = readPackageJson(root);
  const range: string | undefined = json.dependencies?.[pkg] ?? json.devDependencies?.[pkg];
  if (!range) throw new Error(`${pkg} is not a dependency of this project.`);
  return versionFromRange(range, info);
}

async function versionOnRef(root: string, pkg: string, ref: string, info: PackageInfo): Promise<string> {
  const text = await tryGit(root, ['show', `${ref}:package.json`]);
  const json = text ? JSON.parse(text) : readPackageJson(root);
  const range = json.dependencies?.[pkg] ?? json.devDependencies?.[pkg];
  if (!range) throw new Error(`${pkg} is not a dependency on ${ref}.`);
  return versionFromRange(range, info);
}

/** "^18.2.0" → the newest published 18.x at or above 18.2.0 that npm would install. */
export function versionFromRange(range: string, info: { versions: string[] }): string {
  const m = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(range);
  if (!m) throw new Error(`Cannot read version range "${range}".`);
  const major = Number(m[1]);
  const floor = `${m[1]}.${m[2] ?? 0}.${m[3] ?? 0}`;
  const tilde = range.trim().startsWith('~');
  const exact = /^\d/.test(range.trim());
  if (exact && info.versions.includes(floor)) return floor;
  const ok = info.versions.filter((v) => !v.includes('-') && majorOf(v) === major && compareSemver(v, floor) >= 0 && (!tilde || v.split('.')[1] === floor.split('.')[1]));
  return ok.at(-1) ?? floor;
}

function companionBumps(root: string, pkg: string, to: string, target: string | undefined, isDev: boolean) {
  const json = readPackageJson(root);
  const deps = { ...json.dependencies, ...json.devDependencies } as Record<string, string>;
  const bumps: { name: string; version: string; spec: string; dev: boolean }[] = [];
  const add = (name: string, version: string, dev: boolean) => bumps.push({ name, version, spec: `${name}@${version}`, dev });
  if (target) add(pkg, target, isDev);
  for (const m of majorsCrossed('0.0.0', to).slice(-1)) {
    for (const [name, range] of Object.entries(guideFor(pkg, m)?.companions ?? {})) {
      if (!deps[name]) continue; // only packages the project already uses
      const have = /(\d+)/.exec(deps[name]!)?.[1];
      const want = /(\d+)/.exec(range)?.[1];
      if (have && want && Number(have) >= Number(want)) continue;
      add(name, range, !!json.devDependencies?.[name]);
    }
  }
  return bumps;
}

export function branchName(pkg: string, to: string): string {
  return `landbump/${pkg.replace(/^@/, '').replace(/\//g, '-')}-${to}`;
}

function ensureIgnored(root: string) {
  const gi = join(root, '.gitignore');
  const text = existsSync(gi) ? readFileSync(gi, 'utf8') : '';
  if (/^\/?\.landbump\/?$/m.test(text)) return;
  // Not committed by us: written to .git/info/exclude so the run never dirties the tree.
  const exclude = join(root, '.git', 'info', 'exclude');
  if (existsSync(join(root, '.git'))) {
    mkdirSync(join(root, '.git', 'info'), { recursive: true });
    const ex = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
    if (!/^\.landbump\/?$/m.test(ex)) writeFileSync(exclude, ex + (ex.endsWith('\n') || !ex ? '' : '\n') + '.landbump/\n');
  }
}

const secs = (t: number) => `${((Date.now() - t) / 1000).toFixed(1)}s`;
const pad = (left: string, right: string, width = 60) => `${left.padEnd(width)} ${right}`;
const trim = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function systemPrompt(pkg: string, from: string, to: string, bcs: BreakingChange[], plan: PlanStep[], config: Config, bumpOk: boolean, bumps: string[]): string {
  const list = bcs.map((b) => `- ${b.id} ${b.title} (${b.area}): ${b.summary}`).join('\n');
  const steps = plan.filter((p) => p.action === 'change').map((p, i) => `${i + 1}. ${p.bc}: ${p.approach}`).join('\n');
  return `You are landbump, finishing a dependency upgrade in this repository: ${pkg} ${from} → ${to}. The version bump is already committed (${bumps.join(', ') || 'by the bot that opened the PR'}${bumpOk ? '' : '; the install failed and needs fixing first'}).

You work one step at a time. Each step is one breaking change and becomes its own commit, so change only what that step needs. A person reviews the result.

Rules — a test guard and the checks verify these after you finish:
- Never delete, skip (.skip, xit, .todo) or loosen a test or assertion to make it pass. Tests change only where the upgrade changed the API they call, and then keep asserting the same behaviour.
- Never add @ts-nocheck; avoid @ts-ignore, @ts-expect-error, eslint-disable and "as any" (each one is listed in the PR).
- Do not change package.json scripts or test-runner configuration to exclude anything.
- You cannot run arbitrary commands. Run the project's own checks with run_check (${configuredChecks(config).join(', ')}). Change dependencies only with set_dependencies / remove_dependency; packages tied by peer ranges go in one set_dependencies call.
- .github/, lockfiles and landbump.config.json are protected; secrets files are unreadable.
- Read a file before editing it. Keep the project's existing style.
- When the step is done, call step_done with one sentence for the PR. If it cannot be done safely, call cannot_do with the reason — that is better than a risky change.

The breaking changes found in the release notes:
${list}

The plan for this project:
${steps || '(no code changes planned)'}`;
}
