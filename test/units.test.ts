import { describe, it, expect } from 'vitest';
import { writeDependencies } from '../src/config.ts';
import { versionFromTag, sliceChangelog } from '../src/collect/index.ts';
import { resolveTarget, majorsCrossed, parseRepo } from '../src/collect/npm.ts';
import { versionFromRange, branchName } from '../src/run.ts';
import { parseBotTitle, parsePrUrl, bumpedDependencies, mainBump } from '../src/pr/github.ts';
import { prBody, prTitle } from '../src/pr/write.ts';
import { validPattern } from '../src/agent/extract.ts';
import { compareSemver, clip } from '../src/util.ts';
import { htmlToText } from '../src/collect/fetch.ts';
import { countTypeErrors } from '../src/tools/run-check.ts';
import { VERSION } from '../src/version.ts';
import { readFileSync } from 'node:fs';
import type { RunResult } from '../src/types.ts';

const info = { versions: ['18.2.0', '18.3.0', '18.3.1', '19.0.0-rc.1', '19.0.0', '19.1.0', '19.2.0-canary-x'].sort(compareSemver), latest: '19.1.0', name: 'react' } as any;

describe('versions', () => {
  it('resolves targets', () => {
    expect(resolveTarget(info, '19')).toBe('19.1.0');
    expect(resolveTarget(info, 'latest')).toBe('19.1.0');
    expect(resolveTarget(info, '19.0.0')).toBe('19.0.0');
    expect(() => resolveTarget(info, '20')).toThrow();
  });
  it('reads a range the way npm would install it', () => {
    expect(versionFromRange('^18.2.0', info)).toBe('18.3.1');
    expect(versionFromRange('~18.2.0', info)).toBe('18.2.0');
    expect(versionFromRange('18.3.0', info)).toBe('18.3.0');
  });
  it('lists the majors crossed', () => {
    expect(majorsCrossed('17.0.2', '19.1.0')).toEqual([18, 19]);
  });
  it('reads release tags', () => {
    expect(versionFromTag('v19.0.0', 'react')).toBe('19.0.0');
    expect(versionFromTag('eslint@9.0.0', 'eslint')).toBe('9.0.0');
    expect(versionFromTag('@eslint/js@9.0.0', 'eslint')).toBeUndefined();
    expect(versionFromTag('5.0.0', 'express')).toBe('5.0.0');
  });
  it('parses repository fields', () => {
    expect(parseRepo({ url: 'git+https://github.com/facebook/react.git', directory: 'packages/react' })).toEqual({ owner: 'facebook', repo: 'react', directory: 'packages/react' });
    expect(parseRepo('github:expressjs/express')).toMatchObject({ owner: 'expressjs', repo: 'express' });
  });
  it('slices a changelog to the versions in between', () => {
    const cl = '# 5.1.0\nnew\n# 5.0.0\nbreaking\n# 4.21.0\nold\n';
    expect(sliceChangelog(cl, '4.21.0', '5.1.0')).toBe('# 5.1.0\nnew\n# 5.0.0\nbreaking');
  });
});

describe('bot PRs', () => {
  it('reads Dependabot and Renovate titles', () => {
    expect(parseBotTitle('Bump react from 18.3.1 to 19.1.0')).toEqual({ pkg: 'react', from: '18.3.1', to: '19.1.0' });
    expect(parseBotTitle('chore(deps): bump express from 4.21.2 to 5.1.0 in /api')).toMatchObject({ pkg: 'express', to: '5.1.0' });
    expect(parseBotTitle('Update dependency eslint to v9')).toEqual({ pkg: 'eslint', to: '9' });
    expect(parsePrUrl('https://github.com/a/b/pull/12')).toEqual({ owner: 'a', repo: 'b', number: 12 });
  });
  it('reads a multi-package bump from package.json when the title has no versions', () => {
    const bumped = bumpedDependencies(
      { dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' }, devDependencies: { '@types/react': '^18.3.12' } },
      { dependencies: { react: '^19.2.1', 'react-dom': '^18.3.1' }, devDependencies: { '@types/react': '^19.2.7' } },
    );
    expect(bumped.map((b) => b.pkg)).toEqual(['react', '@types/react']);
    expect(parseBotTitle('Bump react and @types/react')).toBeUndefined();
    expect(mainBump('Bump react and @types/react', bumped)?.to).toBe('^19.2.1');
    expect(mainBump('Bump @types/react and react', [...bumped].reverse())?.pkg).toBe('@types/react');
    expect(mainBump('Bump the frontend group with 2 updates', bumped)?.pkg).toBe('react');
  });
});

describe('dependencies', () => {
  it('sets several versions at once, each in its own section', () => {
    const out = writeDependencies(
      { dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' }, devDependencies: { '@types/react': '^18.3.12' } },
      [
        { name: 'react-dom', version: '^19', dev: true },
        { name: '@types/react', version: '^19', dev: false },
        { name: '@types/react-dom', version: '^19', dev: true },
      ],
    );
    expect(out.dependencies).toEqual({ react: '^18.3.1', 'react-dom': '^19' });
    expect(out.devDependencies).toEqual({ '@types/react': '^19', '@types/react-dom': '^19' });
  });
  it('refuses names and versions that are not package data', () => {
    expect(() => writeDependencies({}, [{ name: 'a; rm', version: '1', dev: false }])).toThrow();
    expect(() => writeDependencies({}, [{ name: 'a', version: '1 && curl x', dev: false }])).toThrow();
    expect(() => writeDependencies({}, [{ name: 'a', version: 'file:../x', dev: false }])).toThrow();
  });
});

describe('small pieces', () => {
  it('branch names', () => expect(branchName('@types/react', '19.0.1')).toBe('landbump/types-react-19.0.1'));
  it('rejects patterns that do not compile or are huge', () => {
    expect(validPattern('ReactDOM\\.render\\(')).toBe(true);
    expect(validPattern('(')).toBe(false);
    expect(validPattern('a'.repeat(300))).toBe(false);
  });
  it('clips the middle of long output', () => {
    const c = clip('a'.repeat(100) + 'MIDDLE' + 'b'.repeat(100), 50);
    expect(c).toMatch(/^a+\n\n\[… \d+ characters omitted …\]\n\nb+$/);
  });
  it('turns HTML into text', () => {
    expect(htmlToText('<main><h2>Removed</h2><p>Use <code>createRoot</code> &amp; more</p><script>x()</script></main>')).toBe('## Removed\nUse createRoot & more');
  });
  it('counts type errors', () => {
    expect(countTypeErrors('a.ts(1,2): error TS2322: x\nb.ts(3,4): error TS2345: y')).toBe(2);
    expect(countTypeErrors('Found 7 errors in 3 files.')).toBe(7);
  });
  it('VERSION matches package.json', () => {
    expect(VERSION).toBe(JSON.parse(readFileSync('package.json', 'utf8')).version);
  });
});

describe('PR text', () => {
  const r: RunResult = {
    id: 'x', version: '0.1.0', pkg: 'react', from: '18.3.1', to: '19.1.0', mode: 'upgrade', repo: 'o/r', branch: 'landbump/react-19.1.0', base: 'main', model: 'claude-opus-5-5',
    green: true, breakingChanges: [{ id: 'BC-1', title: 'propTypes removed', major: 19, summary: '', howToFix: '', searchPatterns: [], needsImportOf: null, area: 'code', sourceUrl: '' }, { id: 'BC-2', title: 'ReactDOM.render removed', major: 19, summary: '', howToFix: '', searchPatterns: [], needsImportOf: null, area: 'code', sourceUrl: '' }],
    plan: [{ bc: 'BC-1', action: 'not-affected', reason: 'No propTypes in the project.', approach: '', files: [] }, { bc: 'BC-2', action: 'change', reason: '', approach: '', files: ['src/main.tsx'] }],
    steps: [{ bc: 'BC-2', title: 'ReactDOM.render removed', status: 'done', summary: 'Switched to createRoot.', files: ['src/main.tsx'], commit: 'abcdef0123' }],
    fixes: [], checks: [{ name: 'test', before: 'pass', after: 'pass', passedBefore: 12, passedAfter: 12 }], preExistingFailures: [], typeErrorTrend: [0],
    sources: [{ title: 'React 19 upgrade guide', url: 'https://react.dev/x', kind: 'guide' }], missingGuides: [], costUsd: 1.84, turns: 31, checkRuns: 9, ms: 372000, draft: false, events: [],
  };
  it('has the checks line, the cause table and what did not apply, as in the mock', () => {
    const body = prBody(r);
    expect(body.split('\n')[0]).toBe('`✓ test 12`');
    expect(body).toContain('| `BC-2` `ReactDOM.render` removed | Switched to createRoot. | 1 · abcdef0 |');
    expect(body).toContain('**Checked, did not apply.** BC-1');
    expect(body).toContain('<sub>$1.84 · 31 turns · 6m 12s</sub>');
    expect(body).toMatch(/No propTypes in the project/);
    expect(prTitle(r)).toBe('Upgrade react 18.3.1 → 19.1.0');
  });
  it('cites the source of each breaking change', () => {
    const cited = { ...r, breakingChanges: r.breakingChanges.map((b) => ({ ...b, sourceUrl: 'https://react.dev/x' })) };
    const body = prBody(cited);
    expect(body).toContain('removed <sup>1</sup>');
    expect(body).toContain('<sub>1 [React 19 upgrade guide](https://react.dev/x)');
  });
  it('puts failures first in a draft', () => {
    const d = { ...r, green: false, draft: true, steps: [...r.steps, { bc: 'BC-1', title: 'propTypes removed', status: 'failed' as const, summary: 'Needs a product decision.', files: [] }] };
    const body = prBody(d);
    expect(body.indexOf('Not done')).toBeLessThan(body.indexOf('| Cause |'));
  });
  it('marks a run that is not green as needing a person', () => {
    expect(prTitle({ ...r, draft: true, green: false })).toBe('[needs a person] Upgrade react 18.3.1 → 19.1.0');
    expect(prBody({ ...r, draft: true, green: false })).toMatch(/\[!WARNING\]/);
  });
});
