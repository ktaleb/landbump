import { parseArgs } from 'node:util';
import { upgrade } from './run.js';
import { nextUpgrades } from './next.js';
import { init } from './init.js';
import { runTestGuard } from './guard/test-guard.js';
import { loadConfig } from './config.js';
import { repoRoot, defaultBranch, tryGit } from './git/repo.js';
import { color } from './log.js';
import { VERSION } from './version.js';

const HELP = `landbump ${VERSION} — Dependabot bumps the version. landbump lands it.

Usage
  landbump upgrade <package>[@version]   Upgrade one dependency and open one PR
      --dry-run                          Read the notes and show the plan; change nothing
      --local                            Commit on a branch; do not push or open a PR
      --fix-advisory <GHSA-…>            Upgrade to the smallest version that fixes it
      --max-cost <usd>                   Stop at this spend (default 5)
      --ci-workflow <file>               Start this workflow on the branch after pushing
  landbump takeover <pr-url>             Finish a Dependabot/Renovate major-bump PR
  landbump next [--run]                  List the upgrades worth doing; --run does the first
  landbump init                          Write landbump.config.json and the GitHub workflow
  landbump guard [--base <ref>]          Run the test guard on the current branch

Model access: ANTHROPIC_API_KEY, or a profile from \`ant auth login\`.
GitHub access (PRs): GITHUB_TOKEN, or \`gh auth login\`.
Docs: https://github.com/ktaleb/landbump`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      'dry-run': { type: 'boolean' },
      local: { type: 'boolean' },
      'max-cost': { type: 'string' },
      'fix-advisory': { type: 'string' },
      'ci-workflow': { type: 'string' },
      model: { type: 'string' },
      run: { type: 'boolean' },
      base: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.version) return void console.log(VERSION), 0;
  const [cmd, arg] = positionals;
  if (values.help || !cmd) return void console.log(HELP), 0;

  const cwd = process.cwd();
  const budget = values['max-cost'] ? { maxCostUsd: Number(values['max-cost']) } : undefined;
  const overrides = { ...(budget ? { budget: budget as any } : {}), ...(values.model ? { model: values.model } : {}) };

  switch (cmd) {
    case 'upgrade': {
      if (!arg && !values['fix-advisory']) throw new Error('Name a package: landbump upgrade react@19');
      const r = await upgrade({ cwd, spec: arg, advisory: values['fix-advisory'], dryRun: values['dry-run'], local: values.local, config: overrides, ciWorkflow: values['ci-workflow'] });
      if (values.json) console.log(JSON.stringify(r, null, 2));
      return r.green || values['dry-run'] ? 0 : 2;
    }
    case 'takeover': {
      if (!arg) throw new Error('Give the PR URL: landbump takeover https://github.com/o/r/pull/12');
      const r = await upgrade({ cwd, takeoverUrl: arg, local: values.local, config: overrides, ciWorkflow: values['ci-workflow'] });
      return r.green ? 0 : 2;
    }
    case 'next': {
      const root = await repoRoot(cwd);
      const list = await nextUpgrades(root);
      if (values.json) console.log(JSON.stringify(list, null, 2));
      else if (!list.length) console.log('Nothing is a major version behind.');
      else {
        console.log(color.bold('Upgrades worth doing, first one first'));
        for (const c of list) console.log(`  ${c.pkg.padEnd(28)} ${c.current.padEnd(10)} → ${c.latest.padEnd(10)} ${String(c.importSites).padStart(3)} files  ${c.guide ? 'guide' : ''}`);
      }
      if (values.run && list[0]) {
        const r = await upgrade({ cwd, spec: `${list[0].pkg}@${list[0].latest}`, local: values.local, config: overrides, mode: 'next', ciWorkflow: values['ci-workflow'] });
        return r.green ? 0 : 2;
      }
      return 0;
    }
    case 'init': {
      const written = init(await repoRoot(cwd));
      console.log(written.length ? `Wrote ${written.join(', ')}. Add ANTHROPIC_API_KEY to the repository's secrets.` : 'Already set up.');
      return 0;
    }
    case 'guard': {
      const root = await repoRoot(cwd);
      const base = values.base ?? (await tryGit(root, ['merge-base', 'HEAD', `origin/${await defaultBranch(root)}`]))?.trim() ?? 'HEAD~1';
      const report = await runTestGuard({ cwd: root, base, testGlobs: loadConfig(root).testFiles });
      for (const f of report.failures) console.log(color.red(`✗ ${f}`));
      for (const n of report.notices) console.log(color.yellow(`! ${n}`));
      console.log(report.ok ? color.green(`✓ test guard passed (${report.testFilesChanged} test files changed)`) : color.red('✗ test guard failed'));
      return report.ok ? 0 : 1;
    }
    default:
      console.error(`Unknown command "${cmd}".\n\n${HELP}`);
      return 1;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(color.red(`landbump: ${err instanceof Error ? err.message : String(err)}`));
    if (process.env.LANDBUMP_DEBUG) console.error(err);
    process.exit(1);
  },
);
