import picomatch from 'picomatch';
import { changedFiles, showFile } from '../git/repo.js';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * I-3: the test guard. An upgrade that "passes" because a test was deleted,
 * skipped or loosened is worse than one that fails, so the run is checked
 * against the base branch before the PR can be anything but a draft.
 *
 * It is deliberately mechanical: counts, not judgement. A count that drops is a
 * failure even when the change was right — a person can still merge the draft.
 */
export interface TestMetrics {
  tests: number;
  skipped: number;
  only: number;
  assertions: number;
  strongMatchers: number;
  weakMatchers: number;
}

export interface GuardReport {
  ok: boolean;
  failures: string[];
  notices: string[];
  before: TestMetrics;
  after: TestMetrics;
  testFilesChanged: number;
  passedBefore?: number;
  passedAfter?: number;
}

const EMPTY: TestMetrics = { tests: 0, skipped: 0, only: 0, assertions: 0, strongMatchers: 0, weakMatchers: 0 };

/** Remove comments so a commented-out test is not counted. Crude on purpose: strings rarely hold "//". */
export function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'`\\])\/\/.*$/gm, '$1');
}

const count = (src: string, re: RegExp) => (src.match(re) ?? []).length;

const WEAK = /\.(toBeDefined|toBeTruthy|toBeFalsy|toBeUndefined|toBeNull|toBeNaN)\s*\(\s*\)|\.not\.toThrow\s*\(\s*\)|\.(ok|exists)\s*\(/g;
const STRONG = /\.(toBe|toEqual|toStrictEqual|toMatch|toMatchObject|toContain|toContainEqual|toHaveLength|toHaveProperty|toThrow|toThrowError|toHaveBeenCalledWith|toHaveBeenCalledTimes|toHaveBeenLastCalledWith|toHaveBeenNthCalledWith|toMatchSnapshot|toMatchInlineSnapshot|toBeCloseTo|toBeGreaterThan|toBeGreaterThanOrEqual|toBeLessThan|toBeLessThanOrEqual|toBeInstanceOf|toHaveReturnedWith|resolves|rejects|toHaveTextContent|toHaveAttribute|toBeInTheDocument|toHaveClass|toHaveValue|equal|deepEqual|strictEqual|deepStrictEqual|throws|rejects|match)\s*\(/g;

export function analyzeTestSource(source: string): TestMetrics {
  const src = stripComments(source);
  const skipped = count(src, /\b(xit|xtest|xdescribe)\s*\(|\b(it|test|describe)\.(skip|todo|skipIf|runIf)\b/g);
  const only = count(src, /\b(fit|fdescribe|ftest)\s*\(|\b(it|test|describe)\.only\b/g);
  // Every it(/test( call, including .each and .concurrent, minus the skipped ones.
  const allTests = count(src, /(?<![\w.$])(it|test)(\.(each|concurrent|only|skip|todo|skipIf|runIf|fails))*\s*(\(|`)/g) + count(src, /(?<![\w.$])(xit|xtest|fit|ftest)\s*\(/g);
  const skippedTests = count(src, /(?<![\w.$])(it|test)(\.\w+)*\.(skip|todo)\s*\(|(?<![\w.$])(xit|xtest)\s*\(/g);
  return {
    tests: allTests - skippedTests,
    skipped,
    only,
    assertions: count(src, /(?<![\w.$])expect\s*\(|(?<![\w.$])assert(\.\w+)?\s*\(|\bexpect\.assertions\s*\(/g),
    strongMatchers: count(src, STRONG),
    weakMatchers: count(src, WEAK),
  };
}

function add(a: TestMetrics, b: TestMetrics): TestMetrics {
  return {
    tests: a.tests + b.tests,
    skipped: a.skipped + b.skipped,
    only: a.only + b.only,
    assertions: a.assertions + b.assertions,
    strongMatchers: a.strongMatchers + b.strongMatchers,
    weakMatchers: a.weakMatchers + b.weakMatchers,
  };
}

const SCRIPT_KEYS_WATCHED = ['test', 'lint', 'typecheck', 'build', 'check', 'ci'];

export interface GuardInput {
  cwd: string;
  base: string;
  testGlobs: string[];
  passedBefore?: number;
  passedAfter?: number;
}

export async function runTestGuard(input: GuardInput): Promise<GuardReport> {
  const { cwd, base } = input;
  const isTest = picomatch(input.testGlobs, { dot: true });
  const failures: string[] = [];
  const notices: string[] = [];
  let before = { ...EMPTY };
  let after = { ...EMPTY };
  let testFilesChanged = 0;

  const files = await changedFiles(cwd, base);
  for (const f of files) {
    const oldPath = f.from ?? f.path;
    const oldIsTest = isTest(oldPath);
    const newIsTest = isTest(f.path);

    if (/__snapshots__\/.*\.snap$/.test(f.path) || /\.snap$/.test(f.path)) {
      if (f.status === 'D') failures.push(`Snapshot file deleted: ${f.path}`);
      else notices.push(`Snapshot changed: ${f.path} (explain why in the PR)`);
      continue;
    }

    if (!oldIsTest && !newIsTest) {
      if (f.status !== 'D') {
        const now = readCurrent(cwd, f.path);
        const was = (await showFile(cwd, base, oldPath)) ?? '';
        if (now !== undefined && /@ts-nocheck/.test(now) && !/@ts-nocheck/.test(was)) failures.push(`@ts-nocheck added: ${f.path}`);
        const sup = suppressionsAdded(was, now ?? '');
        if (sup > 0) notices.push(`${sup} type/lint suppression(s) added: ${f.path}`);
        if (f.path === 'package.json' && now) scriptChanges(was, now, failures);
        if (/^(vitest|jest|karma|playwright|mocha)\.config\.|^\.mocharc|^jest\.config/.test(f.path)) notices.push(`Test runner config changed: ${f.path} (check that no tests were excluded)`);
      }
      continue;
    }

    testFilesChanged += 1;
    const oldSrc = oldIsTest && f.status !== 'A' ? ((await showFile(cwd, base, oldPath)) ?? '') : '';
    const newSrc = newIsTest && f.status !== 'D' ? (readCurrent(cwd, f.path) ?? '') : '';
    const a = analyzeTestSource(oldSrc);
    const b = analyzeTestSource(newSrc);
    before = add(before, a);
    after = add(after, b);

    const label = f.from ? `${f.from} → ${f.path}` : f.path;
    if (f.status === 'D' && oldIsTest) {
      failures.push(`Test file deleted: ${f.path} (${a.tests} tests, ${a.assertions} assertions)`);
      continue;
    }
    if (b.tests < a.tests) failures.push(`Tests removed in ${label}: ${a.tests} → ${b.tests}`);
    if (b.skipped > a.skipped) failures.push(`Tests skipped in ${label}: ${a.skipped} → ${b.skipped} skip/todo`);
    if (b.only > a.only) failures.push(`.only added in ${label} (the rest of the suite would not run)`);
    if (b.assertions < a.assertions) failures.push(`Assertions removed in ${label}: ${a.assertions} → ${b.assertions}`);
    if (b.strongMatchers < a.strongMatchers && b.weakMatchers > a.weakMatchers) {
      failures.push(`Assertions loosened in ${label}: exact matchers ${a.strongMatchers} → ${b.strongMatchers}, loose ones ${a.weakMatchers} → ${b.weakMatchers}`);
    }
    const sup = suppressionsAdded(oldSrc, newSrc);
    if (sup > 0) notices.push(`${sup} type/lint suppression(s) added in test ${f.path}`);
  }

  if (input.passedBefore !== undefined && input.passedAfter !== undefined && input.passedAfter < input.passedBefore) {
    failures.push(`Fewer tests passed: ${input.passedBefore} before, ${input.passedAfter} after`);
  }

  return { ok: failures.length === 0, failures, notices, before, after, testFilesChanged, passedBefore: input.passedBefore, passedAfter: input.passedAfter };
}

function readCurrent(cwd: string, path: string): string | undefined {
  const p = join(cwd, path);
  return existsSync(p) ? readFileSync(p, 'utf8') : undefined;
}

export function suppressionsAdded(was: string, now: string): number {
  const re = /@ts-ignore|@ts-expect-error|eslint-disable|\bas any\b|: any\b/g;
  return Math.max(0, count(now, re) - count(was, re));
}

function scriptChanges(was: string, now: string, failures: string[]) {
  try {
    const a = JSON.parse(was || '{}').scripts ?? {};
    const b = JSON.parse(now).scripts ?? {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!SCRIPT_KEYS_WATCHED.some((w) => k === w || k.startsWith(w + ':'))) continue;
      if (a[k] !== b[k]) failures.push(`package.json script "${k}" changed: ${JSON.stringify(a[k])} → ${JSON.stringify(b[k])} (checks must run what a person wrote)`);
    }
  } catch {
    failures.push('package.json is not valid JSON after the run');
  }
}

/** "Tests  312 passed (312)" (vitest), "Tests:       312 passed, 312 total" (jest), "# pass 312" (node:test), "312 passing" (mocha). */
export function parsePassedCount(output: string): number | undefined {
  const clean = output.replace(/\x1b\[[0-9;]*m/g, '');
  const patterns = [/Tests:?\s+(?:\d+ failed[^\d]+)?(\d+) passed/, /^# pass (\d+)/m, /(\d+) passing/, /ℹ pass (\d+)/];
  for (const re of patterns) {
    const all = [...clean.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'))];
    const last = all.at(-1);
    if (last) return Number(last[1]);
  }
  return undefined;
}
