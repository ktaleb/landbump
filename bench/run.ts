// Runs landbump on the benchmark cases, for real, and appends one line per run to
// bench/results/runs.jsonl. Nothing here is staged: the README table, the figures
// and the demo GIF are all built from these lines and the run logs they point to.
//
//   node --experimental-strip-types bench/run.ts --case react-19 --runs 3
import { cpSync, mkdirSync, readFileSync, readdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { nextRunBudget, record, spent, TOTAL_CAP } from './spend.ts';

const { values } = parseArgs({ options: { case: { type: 'string', multiple: true }, runs: { type: 'string', default: '1' }, 'max-cost': { type: 'string', default: '5' } } });
const root = resolve(import.meta.dirname, '..');
const cases = values.case?.length ? values.case : readdirSync(join(root, 'bench/cases'));
const runs = Number(values.runs);
const cli = join(root, 'dist/landbump.js');
if (!process.env.ANTHROPIC_API_KEY) throw new Error('Set ANTHROPIC_API_KEY.');
mkdirSync(join(root, 'bench/results/logs'), { recursive: true });

const sh = (cwd: string, cmd: string, args: string[]) => execFileSync(cmd, args, { cwd, stdio: 'pipe', shell: process.platform === 'win32' }).toString();

for (const name of cases) {
  const spec = JSON.parse(readFileSync(join(root, 'bench/cases', name, 'case.json'), 'utf8'));
  for (let i = 1; i <= runs; i++) {
    // A fresh directory per run; old ones stay under bench/.work (git-ignored) for inspection.
    const work = join(root, 'bench/.work', `${name}-${Date.now()}`);
    cpSync(join(root, 'bench/cases', name), work, { recursive: true, filter: (p) => !p.includes('node_modules') && !p.endsWith('case.json') });
    sh(work, 'git', ['init', '-q', '-b', 'main']);
    sh(work, 'git', ['add', '-A']);
    sh(work, 'git', ['-c', 'user.name=bench', '-c', 'user.email=bench@localhost', 'commit', '-qm', 'case']);
    sh(work, 'npm', ['ci', '--no-audit', '--no-fund']);
    const budget = nextRunBudget();
    if (budget === null) {
      console.log(`Stopped: $${spent().toFixed(2)} of the $${TOTAL_CAP} total cap is spent.`);
      process.exit(0);
    }
    const maxCost = Math.min(budget, Number(values['max-cost']));
    console.log(`\n── ${name} run ${i}/${runs} · budget $${maxCost.toFixed(2)} · spent so far $${spent().toFixed(2)} of $${TOTAL_CAP} ──`);
    const started = Date.now();
    const r = spawnSync(process.execPath, [cli, 'upgrade', spec.spec, '--local', '--max-cost', String(maxCost)], { cwd: work, stdio: 'inherit', env: { ...process.env, FORCE_COLOR: '1' } });
    let runDir: string | undefined;
    try {
      runDir = readdirSync(join(work, '.landbump/runs')).sort().at(-1);
    } catch {
      runDir = undefined;
    }
    const run = runDir ? JSON.parse(readFileSync(join(work, '.landbump/runs', runDir, 'run.json'), 'utf8')) : undefined;
    const test = run?.checks?.find((c: any) => c.name === 'test');
    const line = {
      case: name,
      title: spec.title,
      spec: spec.spec,
      at: new Date().toISOString(),
      landbump: run?.version,
      model: run?.model,
      from: run?.from,
      to: run?.to,
      exit: r.status,
      green: !!run?.green,
      allChecks: run ? run.checks.length > 0 && run.checks.every((c: any) => c.after === 'pass') : false,
      guardOk: !!run?.guard?.ok,
      testsBefore: test?.passedBefore ?? null,
      testsAfter: test?.passedAfter ?? null,
      breakingChanges: run?.breakingChanges?.length ?? 0,
      applied: run?.steps?.filter((s: any) => s.status === 'done').length ?? 0,
      failedSteps: run?.steps?.filter((s: any) => s.status === 'failed').length ?? 0,
      costUsd: run?.costUsd ?? null,
      turns: run?.turns ?? null,
      ms: run?.ms ?? Date.now() - started,
      stoppedBy: run?.stoppedBy ?? null,
      log: runDir ? `bench/results/logs/${name}-${runDir}.json` : null,
    };
    if (runDir) {
      cpSync(join(work, '.landbump/runs', runDir, 'run.json'), join(root, line.log!));
      cpSync(join(work, '.landbump/runs', runDir, 'PR.md'), join(root, line.log!.replace(/\.json$/, '.PR.md')));
      writeFileSync(join(root, line.log!.replace(/\.json$/, '.diff')), sh(work, 'git', ['diff', 'main...HEAD']));
    }
    // A cost we cannot read (a crash before run.json) is booked at the whole budget it was given.
    record(`bench ${name}`, line.costUsd ?? maxCost);
    appendFileSync(join(root, 'bench/results/runs.jsonl'), JSON.stringify(line) + '\n');
    console.log(`→ ${line.green ? 'PASS' : 'FAIL'}  $${line.costUsd?.toFixed(2)}  ${Math.round(line.ms / 1000)}s`);
  }
}
