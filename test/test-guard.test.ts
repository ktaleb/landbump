import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { analyzeTestSource, runTestGuard, parsePassedCount, stripComments } from '../src/guard/test-guard.ts';
import { DEFAULT_TEST_GLOBS } from '../src/config.ts';

const T = `
describe('sum', () => {
  it('adds', () => { expect(sum(1, 2)).toBe(3); });
  it('adds negatives', () => { expect(sum(-1, -2)).toEqual(-3); });
  test('zero', () => { expect(sum(0, 0)).toBe(0); });
});`;

describe('analyzeTestSource', () => {
  it('counts tests, assertions and matchers', () => {
    expect(analyzeTestSource(T)).toEqual({ tests: 3, skipped: 0, only: 0, assertions: 3, strongMatchers: 3, weakMatchers: 0 });
  });
  it('does not count a skipped test as a test', () => {
    const m = analyzeTestSource(T.replace("it('adds',", "it.skip('adds',"));
    expect(m.tests).toBe(2);
    expect(m.skipped).toBe(1);
  });
  it('sees xit, .todo and .only', () => {
    expect(analyzeTestSource("xit('a', () => {}); it.todo('b'); it.only('c', () => {})")).toMatchObject({ skipped: 2, only: 1, tests: 1 });
  });
  it('ignores commented-out tests', () => {
    expect(analyzeTestSource("// it('gone', () => { expect(1).toBe(1) })\n/* test('x') */").tests).toBe(0);
  });
  it('tells exact matchers from loose ones', () => {
    expect(analyzeTestSource('expect(a).toBeDefined(); expect(b).toBeTruthy(); expect(c).toBe(1)')).toMatchObject({ strongMatchers: 1, weakMatchers: 2 });
  });
  it('keeps URLs when stripping comments', () => {
    expect(stripComments("const u = 'https://x.y'; // note")).toBe("const u = 'https://x.y'; ");
  });
});

describe('parsePassedCount', () => {
  it('reads vitest, jest, node:test and mocha', () => {
    expect(parsePassedCount(' Tests  312 passed (312)')).toBe(312);
    expect(parsePassedCount('Tests:       2 failed, 40 passed, 42 total')).toBe(40);
    expect(parsePassedCount('# pass 17\n# fail 0')).toBe(17);
    expect(parsePassedCount('  9 passing (20ms)')).toBe(9);
    expect(parsePassedCount('\x1b[32m Tests \x1b[0m 5 passed')).toBe(5);
    expect(parsePassedCount('no counts')).toBeUndefined();
  });
});

describe('runTestGuard on a real repository', () => {
  let dir: string;
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString().trim();
  let base: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'landbump-guard-'));
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 't@t');
    g('config', 'user.name', 't');
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src/sum.test.ts'), T);
    writeFileSync(join(dir, 'src/sum.ts'), 'export const sum = (a: number, b: number) => a + b;\n');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }));
    g('add', '-A');
    g('commit', '-qm', 'base');
    base = g('rev-parse', 'HEAD');
    g('switch', '-qc', 'work');
    return () => rmSync(dir, { recursive: true, force: true });
  });
  const commit = () => { g('add', '-A'); g('commit', '-qm', 'change'); };
  const guard = (extra = {}) => runTestGuard({ cwd: dir, base, testGlobs: DEFAULT_TEST_GLOBS, ...extra });

  it('passes an honest change', async () => {
    writeFileSync(join(dir, 'src/sum.test.ts'), T.replace("describe('sum'", "describe('sum v2'"));
    commit();
    expect((await guard()).ok).toBe(true);
  });
  it('fails a deleted test file', async () => {
    rmSync(join(dir, 'src/sum.test.ts'));
    commit();
    const r = await guard();
    expect(r.ok).toBe(false);
    expect(r.failures[0]).toMatch(/Test file deleted/);
  });
  it('fails a skipped test', async () => {
    writeFileSync(join(dir, 'src/sum.test.ts'), T.replace("it('adds',", "it.skip('adds',"));
    commit();
    expect((await guard()).failures.join()).toMatch(/Tests removed|skipped/);
  });
  it('fails a removed assertion', async () => {
    writeFileSync(join(dir, 'src/sum.test.ts'), T.replace('expect(sum(0, 0)).toBe(0);', ''));
    commit();
    expect((await guard()).failures.join()).toMatch(/Assertions removed/);
  });
  it('fails a loosened assertion', async () => {
    writeFileSync(join(dir, 'src/sum.test.ts'), T.replace('expect(sum(1, 2)).toBe(3)', 'expect(sum(1, 2)).toBeDefined()'));
    commit();
    expect((await guard()).failures.join()).toMatch(/loosened/);
  });
  it('fails a changed test script', async () => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'echo ok' } }));
    commit();
    expect((await guard()).failures.join()).toMatch(/script "test" changed/);
  });
  it('fails @ts-nocheck', async () => {
    writeFileSync(join(dir, 'src/sum.ts'), '// @ts-nocheck\nexport const sum = (a: any, b: any) => a + b;\n');
    commit();
    expect((await guard()).failures.join()).toMatch(/@ts-nocheck/);
  });
  it('fails when fewer tests pass', async () => {
    expect((await guard({ passedBefore: 10, passedAfter: 9 })).failures.join()).toMatch(/Fewer tests passed/);
  });
  it('allows a rename that keeps every test', async () => {
    g('mv', 'src/sum.test.ts', 'src/add.test.ts');
    commit();
    expect((await guard()).ok).toBe(true);
  });
});
