import type { RunResult } from '../types.js';
import { formatDuration, formatUsd } from '../util.js';

const code = (s: string) => '`' + s.replace(/`/g, "'") + '`';
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s*\n+\s*/g, ' ').trim();
/** Wrap API names in a title in backticks: "ReactDOM.render removed" → "`ReactDOM.render` removed". */
const codeify = (s: string) => (s.includes('`') ? s : s.replace(/([A-Za-z_$][\w$]*(?:\.[\w$]+)+(?:\(\))?|[A-Za-z_$][\w$]*\(\)|<[A-Za-z.]+>|@[\w/-]+)/g, '`$1`'));

export function prTitle(r: RunResult): string {
  const base = `Upgrade ${r.pkg} ${r.from} → ${r.to}`;
  return r.draft ? `[needs a person] ${base}` : base;
}

/** The checks line: `✓ install` `✓ typecheck` `✓ test 312` `✓ guard`. */
export function checksLine(r: RunResult): string {
  const parts = r.checks.map((c) => {
    const ok = c.after === 'pass';
    const pre = !ok && c.before === 'fail' ? ' (failing before)' : '';
    return code(`${ok ? '✓' : '✗'} ${c.name}${c.name === 'test' && c.passedAfter !== undefined ? ` ${c.passedAfter}` : ''}${pre}`);
  });
  if (r.guard) parts.push(code(`${r.guard.ok ? '✓' : '✗'} guard`));
  return parts.join(' ');
}

export function resultLine(r: RunResult): string {
  return `${formatUsd(r.costUsd)} · ${r.turns} turns · ${formatDuration(r.ms)}`;
}

export function prBody(r: RunResult): string {
  const out: string[] = [];
  const cite = new Map<string, number>();
  const sup = (url: string) => {
    if (!r.sources.some((s) => s.url === url)) return '';
    if (!cite.has(url)) cite.set(url, cite.size + 1);
    return ` <sup>${cite.get(url)}</sup>`;
  };
  const bc = (id: string) => r.breakingChanges.find((b) => b.id === id);

  out.push(checksLine(r) || '_No checks are configured._', '');

  if (r.draft) {
    out.push('> [!WARNING]');
    out.push(`> **Not green${r.stoppedBy ? ` — ${r.stoppedBy}` : ''}.** landbump could not finish this upgrade on its own. Each commit below is one breaking change and can be kept or dropped on its own.`);
    out.push('');
  }

  const failed = r.steps.filter((s) => s.status === 'failed');
  const notDone = () => {
    if (!failed.length && !(r.guard && !r.guard.ok)) return;
    const items = [
      ...failed.map((s) => `${code(s.bc)} ${codeify(s.title)} — ${s.summary}`),
      ...(r.guard && !r.guard.ok ? r.guard.failures.map((f) => `test guard — ${f}`) : []),
    ];
    out.push(`**Not done — needs a decision.** ${items.join(' · ')}`, '');
  };
  if (r.draft) notDone(); // failures first

  const done = r.steps.filter((s) => s.status === 'done');
  if (done.length || r.fixes.length) {
    out.push('| Cause | Change | Files |', '|---|---|---|');
    for (const s of done) {
      const b = bc(s.bc);
      const mods = s.codemods?.length ? ` · codemod ${s.codemods.map(code).join(', ')}` : '';
      out.push(`| ${code(s.bc)} ${cell(codeify(s.title))}${b ? sup(b.sourceUrl) : ''}${mods} | ${cell(s.summary)} | ${s.files.length}${s.commit ? ` · ${s.commit.slice(0, 7)}` : ''} |`);
    }
    for (const f of r.fixes) out.push(`| follow-up | ${cell(f.summary)} | ${f.commit ? f.commit.slice(0, 7) : '—'} |`);
    out.push('');
  }

  if (!r.draft) notDone();

  const skipped = r.plan.filter((p) => p.action === 'not-affected').map((p) => p.bc);
  if (skipped.length) out.push(`**Checked, did not apply.** ${skipped.join(' · ')}`, '');

  const notes = [...cite.entries()].sort((a, b) => a[1] - b[1]).map(([url, n]) => `${n} [${r.sources.find((s) => s.url === url)!.title}](${url})`);
  out.push(`<sub>${[...notes, resultLine(r)].join(' · ')}</sub>`, '');

  // Everything a reviewer may want to check, folded.
  out.push('<details><summary>Details — checks, test guard, every breaking change, sources</summary>', '');
  out.push('| Check | Before | After |', '|---|---|---|');
  const t = (s: string) => (s === 'pass' ? '✓' : s === 'fail' ? '✗' : '—');
  for (const c of r.checks) {
    const n = (v?: number) => (v !== undefined ? ` ${v} passed` : '');
    out.push(`| ${c.name} | ${t(c.before)}${n(c.passedBefore)} | ${t(c.after)}${n(c.passedAfter)} |`);
  }
  if (r.preExistingFailures.length) out.push('', `Already failing on \`${r.base}\` before the upgrade, so not counted against it: ${r.preExistingFailures.join(', ')}.`);
  if (r.guard) {
    const a = r.guard.before;
    const b = r.guard.after;
    out.push('', `**Test guard** ${r.guard.ok ? 'passed' : 'failed'}: ${r.guard.testFilesChanged} test file(s) changed; tests ${a.tests} → ${b.tests}, assertions ${a.assertions} → ${b.assertions}, skips ${a.skipped} → ${b.skipped}${r.guard.passedBefore !== undefined ? `; passing ${r.guard.passedBefore} → ${r.guard.passedAfter ?? '?'}` : ''}.`);
    for (const n of r.guard.notices) out.push(`- ${n}`);
  }
  if (r.typeErrorTrend.length > 1) out.push('', `Type errors after each step: ${r.typeErrorTrend.join(' → ')}.`);
  out.push('', '| | Breaking change | Here |', '|---|---|---|');
  for (const b of r.breakingChanges) {
    const p = r.plan.find((x) => x.bc === b.id);
    const s = r.steps.find((x) => x.bc === b.id);
    const status = s?.status === 'done' ? 'changed' : s?.status === 'failed' ? 'not done' : 'did not apply';
    out.push(`| ${code(b.id)} | ${cell(codeify(b.title))} — ${cell(b.summary)} | ${status}${p?.reason ? `: ${cell(p.reason)}` : ''} |`);
  }
  out.push('', 'Sources read:');
  for (const s of r.sources) out.push(`- [${s.title}](${s.url})`);
  for (const m of r.missingGuides) out.push(`- could not read ${m}`);
  if (r.advisory) out.push('', `Upgrade made to fix [${r.advisory.ghsa}](${r.advisory.url}) (${r.advisory.severity}): ${r.advisory.summary}`);
  out.push('', '</details>', '');
  out.push(`<sub>landbump ${r.version} · ${r.model} · ${r.checkRuns} check runs · it pushes only this branch and never merges</sub>`);
  return out.join('\n');
}
