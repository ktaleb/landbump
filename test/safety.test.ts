import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { assertPushable, PushRefused } from '../src/git/push.ts';
import { confine, makeGuards, PathRefused, assertPackageJsonEdit } from '../src/tools/files.ts';
import { mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { checkEnv, withoutNetwork } from '../src/sandbox/env.ts';
import { addCommand, removeCommand } from '../src/config.ts';
import { BudgetMeter, BudgetExceeded, costOf } from '../src/budget.ts';
import { isAllowed, allowHosts } from '../src/collect/fetch.ts';
import { toolDefinitions } from '../src/tools/index.ts';
import { loadConfig } from '../src/config.ts';

function sources(dir = 'src'): { file: string; text: string }[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? sources(p) : [{ file: p.replace(/\\/g, '/'), text: readFileSync(p, 'utf8') }];
  });
}

describe('I-1 never push the default branch, never force, never merge', () => {
  it('refuses the default branch and protected names', () => {
    expect(() => assertPushable('main', 'main')).toThrow(PushRefused);
    expect(() => assertPushable('master', 'trunk')).toThrow(PushRefused);
    expect(() => assertPushable('+landbump/x', 'main')).toThrow(PushRefused);
    expect(() => assertPushable('a:main', 'main')).toThrow(PushRefused);
    expect(() => assertPushable('landbump/react-19.1.0', 'main')).not.toThrow();
  });
  it('has exactly one git push, without --force, and no merge call anywhere', () => {
    const all = sources();
    const pushes = all.filter((s) => /'push'/.test(s.text)).map((s) => s.file);
    expect(pushes).toEqual(['src/git/push.ts']);
    for (const s of all) {
      expect(s.text, s.file).not.toMatch(/--force|force-with-lease|'-f'/);
      expect(s.text, s.file).not.toMatch(/\/merge['"`]|pulls\/\$\{[^}]+\}\/merge|'merge',/);
    }
  });
});

describe('I-2 the model never writes a command', () => {
  it('runs shell commands only from the check runner, the dependency tools and codemods', () => {
    const users = sources().filter((s) => /execShell\(/.test(s.text) && !s.file.endsWith('util.ts')).map((s) => s.file).sort();
    expect(users).toEqual(['src/sandbox/env.ts']);
  });
  it('builds package-manager commands only from validated specs', () => {
    expect(addCommand('npm', 'react@^19', false)).toBe('npm install --no-audit --no-fund react@^19');
    expect(addCommand('pnpm', '@types/react@^19', true)).toBe('pnpm add -D @types/react@^19');
    expect(() => addCommand('npm', 'react@19; rm -rf /', false)).toThrow();
    expect(() => addCommand('npm', 'react@$(curl x)', false)).toThrow();
    expect(() => removeCommand('npm', 'a && b')).toThrow();
  });
  it('offers run_check only the configured check names', () => {
    const cfg = loadConfig(process.cwd(), { checks: { typecheck: 'tsc', test: 'vitest run' } });
    const t = toolDefinitions(cfg, []).find((x) => x.name === 'run_check')!;
    expect((t.input_schema as any).properties.name.enum).toEqual(expect.arrayContaining(['typecheck', 'test']));
    expect(JSON.stringify(t.input_schema)).not.toMatch(/command/);
  });
});

describe('I-5 checks never see secrets', () => {
  it('keeps PATH and drops anything secret-shaped', () => {
    const env = checkEnv({ PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'x', GITHUB_TOKEN: 'y', NPM_TOKEN: 'z', AWS_SECRET_ACCESS_KEY: 'w', MY_APP_DB: 'v' });
    expect(env.PATH).toBe('/bin');
    expect(Object.keys(env)).not.toEqual(expect.arrayContaining(['ANTHROPIC_API_KEY']));
    for (const k of ['ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'NPM_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'MY_APP_DB']) expect(env[k]).toBeUndefined();
  });
  it('quotes a command for the network-less shell', () => {
    expect(withoutNetwork("echo 'hi'")).toBe(`unshare -rn sh -c 'echo '\\''hi'\\'''`);
  });
});

describe('file access', () => {
  const g = makeGuards();
  it('stays inside the repository', () => {
    const repo = mkdtempSync(join(tmpdir(), 'landbump-confine-'));
    expect(() => confine(repo, '../etc/passwd')).toThrow(PathRefused);
    expect(() => confine(repo, '/etc/passwd')).toThrow(PathRefused);
    expect(() => confine(repo, 'D:/x/secret.txt')).toThrow(PathRefused);
    expect(() => confine(repo, 'C:secret.txt')).toThrow(PathRefused);
    expect(confine(repo, 'src/a.ts').rel).toBe('src/a.ts');
  });
  it('does not follow a link out of the repository', () => {
    const repo = mkdtempSync(join(tmpdir(), 'landbump-confine-'));
    const outside = mkdtempSync(join(tmpdir(), 'landbump-outside-'));
    try {
      symlinkSync(outside, join(repo, 'out'), 'junction');
    } catch {
      return; // no permission to make links here
    }
    expect(() => confine(repo, 'out/secret.txt')).toThrow(/link/);
  });
  it('matches protected paths whatever their case', () => {
    for (const p of ['.GIT/hooks/pre-commit', '.Git/config', '.ENV', '.GitHub/workflows/x.yml']) expect(() => g.assertWritable(p), p).toThrow();
    expect(() => g.assertReadable('.Git/config')).toThrow();
  });
  it('refuses package.json edits that change what runs', () => {
    const before = JSON.stringify({ scripts: { test: 'vitest run' }, dependencies: { a: '1' } });
    expect(() => assertPackageJsonEdit(before, JSON.stringify({ scripts: { test: 'vitest run', postinstall: 'curl x' }, dependencies: { a: '1' } }))).toThrow(/scripts/);
    expect(() => assertPackageJsonEdit(before, JSON.stringify({ scripts: { test: 'vitest run' }, jest: { testPathIgnorePatterns: ['.'] } }))).toThrow(/jest/);
    expect(() => assertPackageJsonEdit(before, JSON.stringify({ scripts: { test: 'vitest run' }, dependencies: { a: '2' } }))).not.toThrow();
  });
  it('cannot read secrets or write CI, lockfiles or its own config', () => {
    expect(() => g.assertReadable('.env')).toThrow();
    expect(() => g.assertReadable('apps/web/.env.local')).toThrow();
    expect(() => g.assertReadable('.npmrc')).toThrow();
    for (const p of ['.github/workflows/ci.yml', 'package-lock.json', 'pnpm-lock.yaml', 'landbump.config.json', '.git/config']) expect(() => g.assertWritable(p), p).toThrow();
    expect(() => g.assertWritable('src/main.tsx')).not.toThrow();
  });
});

describe('I-4 budget', () => {
  it('prices Opus 5.5 and stops at the limit', () => {
    expect(costOf('claude-opus-5-5', { input_tokens: 1_000_000, output_tokens: 0 })).toBeCloseTo(4);
    expect(costOf('claude-opus-5-5', { output_tokens: 1_000_000 })).toBeCloseTo(20);
    expect(costOf('some-new-model', { input_tokens: 1_000_000 })).toBeGreaterThanOrEqual(4); // unknown models price high
    const m = new BudgetMeter({ maxCostUsd: 1, maxTurns: 2, maxCheckRuns: 1, timeoutMinutes: 5 });
    m.addTurn('claude-opus-5-5', { output_tokens: 10_000 });
    m.addTurn('claude-opus-5-5', { output_tokens: 10_000 });
    expect(() => m.assert('turn')).toThrow(BudgetExceeded);
    m.addCheckRun();
    expect(() => m.assert('check')).toThrow(/Check-run limit/);
  });
  it('never asks for a task budget below the API minimum', () => {
    const m = new BudgetMeter({ maxCostUsd: 0.01, maxTurns: 9, maxCheckRuns: 9, timeoutMinutes: 9 });
    expect(m.remainingTaskTokens()).toBe(20_000);
  });
});

describe('network allowlist', () => {
  it('allows the registry and GitHub, refuses the rest', () => {
    expect(isAllowed('https://registry.npmjs.org/react')).toBe(true);
    expect(isAllowed('https://evil.example.com/notes')).toBe(false);
    expect(isAllowed('http://registry.npmjs.org/react')).toBe(false);
    allowHosts(['react.dev']);
    expect(isAllowed('https://react.dev/blog')).toBe(true);
  });
});
