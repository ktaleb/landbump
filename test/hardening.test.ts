// The protections a model-written test or script would try to get around. Each one
// is exercised for real: a real repository, real git, a real child process.
import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { runSandboxed } from '../src/sandbox/env.ts';
import { commitAll, gitFingerprint, assertGitUnchanged, RepositoryTampered, takePushCredentials, pushConfig } from '../src/git/repo.ts';
import { makeGuards } from '../src/tools/files.ts';
import { BudgetMeter } from '../src/budget.ts';

describe('a check runs without your secrets', () => {
  it('gets an empty HOME, no API key, no GitHub token and no global git config', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'landbump-env-'));
    process.env.ANTHROPIC_API_KEY = 'sk-ant-should-not-leak';
    process.env.LANDBUMP_GITHUB_TOKEN = 'ghs_should_not_leak';
    try {
      const r = await runSandboxed(
        `node -e "console.log(JSON.stringify({ home: process.env.HOME, key: process.env.ANTHROPIC_API_KEY ?? null, token: process.env.LANDBUMP_GITHUB_TOKEN ?? null, gc: process.env.GIT_CONFIG_GLOBAL, nosys: process.env.GIT_CONFIG_NOSYSTEM }))"`,
        { cwd: dir, network: false, timeoutMs: 30_000 },
      );
      const seen = JSON.parse(r.stdout.trim().split('\n').at(-1)!);
      expect(seen.key).toBeNull();
      expect(seen.token).toBeNull();
      expect(seen.home).not.toBe(homedir());
      expect(seen.gc).toContain(seen.home);
      expect(seen.nosys).toBe('1');
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.LANDBUMP_GITHUB_TOKEN;
    }
  });
});

describe('git cannot be turned against landbump', () => {
  let dir: string;
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString().trim();
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'landbump-git-'));
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 't@t');
    g('config', 'user.name', 't');
    writeFileSync(join(dir, 'a.txt'), 'a\n');
    g('add', '-A');
    g('commit', '-qm', 'base');
  });

  it('never runs a hook a check installed', async () => {
    // The hook lives outside the work tree, as one a check installed would, so the
    // commit itself is allowed and only the hook is in question.
    const hooks = mkdtempSync(join(tmpdir(), 'landbump-hooks-'));
    const ran = mkdtempSync(join(tmpdir(), 'landbump-ran-'));
    const marker = join(ran, 'HOOK-RAN');
    for (const name of ['pre-commit', 'commit-msg', 'post-commit']) {
      const hook = join(hooks, name);
      writeFileSync(hook, `#!/bin/sh\ntouch "${marker.replace(/\\/g, '/')}"\n`);
      chmodSync(hook, 0o755);
    }
    g('config', 'core.hooksPath', hooks.replace(/\\/g, '/'));
    // Proof the hook works when git is left alone:
    writeFileSync(join(dir, 'a.txt'), 'b\n');
    g('commit', '-qam', 'plain');
    const hooksRun = existsSync(marker);
    if (hooksRun) rmSync(marker);
    writeFileSync(join(dir, 'a.txt'), 'c\n');
    expect(await commitAll(dir, 'change')).toMatch(/^[0-9a-f]{40}$/);
    expect(existsSync(marker)).toBe(false);
    // On a machine where git runs hooks at all, the plain commit above ran it.
    if (process.platform !== 'win32') expect(hooksRun).toBe(true);
  });

  it('notices a change to the repository git config before committing or pushing', async () => {
    const print = await gitFingerprint(dir);
    await assertGitUnchanged(dir, print);
    g('config', 'core.hooksPath', 'h');
    await expect(assertGitUnchanged(dir, print)).rejects.toThrow(RepositoryTampered);
  });

  it('never commits CI, secrets or its own config, whoever wrote them', async () => {
    const guards = makeGuards();
    mkdirSync(join(dir, '.github/workflows'), { recursive: true });
    writeFileSync(join(dir, '.github/workflows/x.yml'), 'on: push\n');
    writeFileSync(join(dir, 'a.txt'), 'b\n');
    await expect(commitAll(dir, 'change', (p) => guards.committable(p))).rejects.toThrow(/\.github\/workflows\/x\.yml/);
    expect(g('rev-list', '--count', 'HEAD')).toBe('1');
  });

  it('takes the push token out of .git/config and hands it only to the push', async () => {
    g('config', 'http.https://github.com/.extraheader', 'AUTHORIZATION: basic dG9rZW4=');
    const restore = await takePushCredentials(dir);
    expect(() => g('config', '--get', 'http.https://github.com/.extraheader')).toThrow();
    expect(pushConfig().join(' ')).toContain('AUTHORIZATION: basic dG9rZW4=');
    await restore();
    expect(g('config', '--get', 'http.https://github.com/.extraheader')).toBe('AUTHORIZATION: basic dG9rZW4=');
  });
});

describe('the budget cannot be switched off', () => {
  const ok = { maxCostUsd: 5, maxTurns: 60, maxCheckRuns: 60, timeoutMinutes: 30 };
  it('refuses a limit that is not a positive number', () => {
    expect(() => new BudgetMeter({ ...ok, maxCostUsd: Number('$5') })).toThrow(/maxCostUsd/);
    expect(() => new BudgetMeter({ ...ok, maxCostUsd: null as unknown as number })).toThrow(/maxCostUsd/);
    expect(() => new BudgetMeter({ ...ok, maxTurns: 0 })).toThrow(/maxTurns/);
  });
  it('lets a turn produce only what the money left can pay for', () => {
    const m = new BudgetMeter({ ...ok, maxCostUsd: 0.5 });
    // $0.50 at $20 per million output tokens is 25,000 tokens.
    expect(m.maxOutputTokens('claude-opus-5-5', 64_000)).toBe(25_000);
    m.addTurn('claude-opus-5-5', { output_tokens: 25_000 });
    expect(m.maxOutputTokens('claude-opus-5-5', 64_000)).toBe(1024);
  });
});
