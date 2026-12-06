// Builds everything people read from measured data, never by hand:
//   docs/index.html            the landing page (GitHub Pages)
//   docs/img/*.png, run.gif    the README's figures
//   README.md                  from site/README.template.md
// Inputs: bench/results/summary.json (npm run bench:render), bench/results/featured.json
// (the run shown as Fig. 1 and Fig. 4) and bench/results/demo.json (the Fig. 2 timeline).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import gifenc from 'gifenc';
const { GIFEncoder, quantize, applyPalette } = gifenc;

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const json = (p) => JSON.parse(read(p));
const summary = json('bench/results/summary.json');
const run = json('bench/results/featured.json');
const demo = json('bench/results/demo.json');
const pkg = json('package.json');
const css = read('site/style.css');
mkdirSync(join(root, 'docs/img'), { recursive: true });

// Point at npm only once the package is really there; until then, run it from GitHub.
const published = await fetch('https://registry.npmjs.org/landbump').then((r) => r.ok).catch(() => false);
const NPX = published ? 'npx landbump' : 'npx github:ktaleb/landbump';

// ── formatting ─────────────────────────────────────────────────────────────
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const usd = (n) => (n === null || n === undefined ? '—' : `$${n.toFixed(2)}`);
const dur = (ms) => {
  if (ms === null || ms === undefined) return '—';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
};
const codeify = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
const titleCode = (s) => (s.includes('`') ? codeify(s) : esc(s).replace(/([A-Za-z_$][\w$]*(?:\.[\w$]+)+(?:\(\))?|[A-Za-z_$][\w$]*\(\))/g, '<code>$1</code>'));
const MARK = `<svg width="30" height="22" viewBox="0 0 30 22" aria-hidden="true"><path d="M2 3 C 10 3, 15 8, 18 17" stroke-width="1.6" fill="none"/><path d="M1 19.5 H29" stroke-width="1.6"/><circle cx="18.6" cy="17.6" r="2.4"/></svg>`;

// ── the numbers ────────────────────────────────────────────────────────────
const t = summary.total;
const featuredCase = summary.cases.find((c) => c.id === demo.case) ?? summary.cases.find((c) => c.measured);
const guardCaught = summary.cases.reduce((n, c) => n + (c.testsWeakened ?? 0), 0);
const facts = [
  { k: `${featuredCase.title}, median`, v: dur(featuredCase.medianMs), s: 'to green' },
  { k: 'Median cost', v: usd(t.medianCostUsd), s: 'per upgrade' },
  { k: 'Tests weakened', v: '0', s: guardCaught ? `in green runs · ${guardCaught} caught` : 'enforced, not promised' },
  { k: 'Benchmark', v: `${t.passed}/${t.runs}`, s: 'runs green' },
];
const factsHtml = facts.map((f) => `<div class="fact"><div class="k">${esc(f.k)}</div><div class="v">${esc(f.v)}<small>${esc(f.s)}</small></div></div>`).join('');
const runsPer = [...new Set(summary.cases.filter((c) => c.measured).map((c) => c.runs))];
const runsText = runsPer.length === 1 ? `${runsPer[0]} run${runsPer[0] === 1 ? "" : "s"} per case` : `${Math.min(...runsPer)}–${Math.max(...runsPer)} runs per case`;

const ciBar = (c) => {
  if (!c.ci) return '';
  const [lo, hi] = c.ci;
  return `<span class="ci"><span class="w" style="left:${(lo * 100).toFixed(1)}%;right:${((1 - hi) * 100).toFixed(1)}%"></span><span class="p" style="left:${(c.rate * 100).toFixed(1)}%"></span></span>`;
};
const benchRows = (withRepo) =>
  summary.cases
    .map((c) =>
      c.measured
        ? `<tr><td>${esc(c.title)}</td>${withRepo ? `<td class="m">bench/${esc(c.id)}</td>` : ''}<td>${ciBar(c)}</td><td class="r m">${c.passed}/${c.runs}</td><td class="r m">${usd(c.medianCostUsd)}</td><td class="r m">${dur(c.medianMs)}</td></tr>`
        : `<tr class="dimrow"><td>${esc(c.title)}</td>${withRepo ? `<td class="m">—</td>` : ''}<td class="m">not yet measured</td><td class="r m">—</td><td class="r m">—</td><td class="r m">—</td></tr>`,
    )
    .join('\n');
const benchTable = (withRepo) => `<table class="bt"><thead><tr><th>Upgrade</th>${withRepo ? '<th>Sample repo</th>' : ''}<th>Pass rate, 95% CI</th><th class="r">Passed</th><th class="r">Median cost</th><th class="r">Median time</th></tr></thead><tbody>${benchRows(withRepo)}</tbody></table>`;

const timelineHtml = `<div class="timeline">${demo.timeline
  .map((r) => `<div class="row${r.gap ? ' gap' : ''}"><span class="t">${esc(r.t)}</span><span class="e"${r.muted ? ' style="color:var(--muted)"' : ''}>${r.mono ? `<span class="mono" style="font-size:.85em">${esc(r.e)}</span>` : codeify(r.e)}</span><span class="s ${r.cls ?? ''}">${esc(r.s)}</span></div>`)
  .join('')}</div>`;

// Fig. 1: the run's own event log.
const lines = run.events.map((e) => [e.kind, e.text]);
const linesHtml = (n = lines.length) => lines.slice(0, n).map(([k, x]) => `<div class="tl tl-${k}">${esc(x) || ' '}</div>`).join('');
const trend = run.typeErrorTrend ?? [];
const maxErr = Math.max(1, ...trend);
const spark = trend.map((n) => `<i style="height:${Math.max(n ? 6 : 2, (n / maxErr) * 100).toFixed(0)}%;${n === 0 ? 'background:var(--pass)' : ''}"></i>`).join('');
const sourceList = (() => {
  const byHost = new Map();
  for (const s of run.sources) {
    const host = new URL(s.url).hostname.replace(/^www\./, '');
    const key = s.kind === 'release' ? `${host} · ${run.pkg} releases` : `${host} · ${s.title}`;
    byHost.set(key, (byHost.get(key) ?? 0) + 1);
  }
  return [...byHost].map(([k, n]) => `${esc(k)}${n > 1 ? ` × ${n}` : ''}`).join('<br>');
})();
const budget = run.budget ?? { maxCostUsd: 5, maxTurns: 60, maxCheckRuns: 25 };

// Fig. 4: the pull request as opened, from the same run.
const cites = new Map();
const sup = (url) => {
  if (!run.sources.some((s) => s.url === url)) return '';
  if (!cites.has(url)) cites.set(url, cites.size + 1);
  return ` <sup>${cites.get(url)}</sup>`;
};
const done = run.steps.filter((s) => s.status === 'done');
const failed = run.steps.filter((s) => s.status === 'failed');
const prRows = done
  .map((s) => {
    const bc = run.breakingChanges.find((b) => b.id === s.bc);
    return `<tr><td><span class="bc">${esc(s.bc)}</span> ${titleCode(s.title)}${bc ? sup(bc.sourceUrl) : ''}</td><td>${codeify(s.summary)}</td><td>${s.files.length} · ${esc((s.commit ?? '').slice(0, 7))}</td></tr>`;
  })
  .concat(run.fixes.map((f) => `<tr><td><span class="bc">follow-up</span></td><td>${codeify(f.summary)}</td><td>${esc((f.commit ?? '').slice(0, 7))}</td></tr>`))
  .join('');
const res = run.checks.map((c) => `<span><b class="${c.after === 'pass' ? '' : 'fail'}">${c.after === 'pass' ? '✓' : '✗'}</b> ${c.name}${c.name === 'test' && c.passedAfter != null ? ` ${c.passedAfter}` : ''}</span>`).join('') + (run.guard ? `<span><b>${run.guard.ok ? '✓' : '✗'}</b> guard</span>` : '');
const notApplied = run.plan.filter((p) => p.action === 'not-affected').map((p) => p.bc);
const footnotes = [...cites].map(([url, n]) => `${n} ${esc(run.sources.find((s) => s.url === url).title)}`).join(' · ');
const prDoc = `<div class="prdoc">
  <div class="h">${esc(run.draft ? '[needs a person] ' : '')}Upgrade ${esc(run.pkg)} ${esc(run.from)} → ${esc(run.to)} <span>#${esc(demo.prNumber)}</span></div>
  <div class="b">
    <div class="res">${res}</div>
    <h4>Changes, against their cause</h4>
    <table><tr><th>Cause</th><th>Change</th><th>Files</th></tr>${prRows}</table>
    ${failed.length ? `<h4>Not done — needs a decision</h4>${failed.map((s) => `<div class="q"><span class="bc">${esc(s.bc)}</span> ${titleCode(s.title)} — ${codeify(s.summary)}</div>`).join('')}` : ''}
    ${notApplied.length ? `<h4>Checked, did not apply</h4><div style="font:12.5px var(--mono);color:#59636e">${notApplied.join(' · ')}</div>` : ''}
    <div style="font:12px/1.7 var(--mono);color:#59636e;margin-top:14px;border-top:1px solid #d1d9e0;padding-top:10px">${footnotes}${footnotes ? '<br>' : ''}${usd(run.costUsd)} · ${run.turns} turns · ${dur(run.ms)} · ${esc(run.model)}</div>
  </div>
</div>`;

const head = (title) => `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Newsreader:ital,opsz,wght@0,6..72,300..600;1,6..72,300..600&family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500;600&display=swap" rel="stylesheet">`;

// ── the landing page ───────────────────────────────────────────────────────
const gh = 'https://github.com/ktaleb/landbump';
const landing = `<!doctype html>
<html lang="en"><head>${head('landbump — Dependabot bumps the version. landbump lands it.')}
<meta name="description" content="An open-source upgrade agent: it reads the changelogs and migration guides, fixes each breaking change in your code, and opens one pull request that cites its reasons.">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 30 22'%3E%3Cpath d='M2 3 C 10 3, 15 8, 18 17' stroke='%2315140f' stroke-width='2' fill='none'/%3E%3Cpath d='M1 19.5 H29' stroke='%2315140f' stroke-width='2'/%3E%3Ccircle cx='18.6' cy='17.6' r='3' fill='%231f6f43'/%3E%3C/svg%3E">
<style>${css}
body{overflow-x:hidden}
.page{max-width:1240px;margin:0 auto;padding:0 40px}
.grid{display:grid;grid-template-columns:180px 1fr;column-gap:48px}
header{display:flex;align-items:center;gap:20px;padding:26px 0;border-bottom:1px solid var(--ink)}
header nav{display:flex;gap:28px;margin-left:auto;font:14px var(--sans);color:var(--ink2)}
header nav a{text-decoration:none}
.ver{font:12px var(--mono);color:var(--muted);border:1px solid var(--rule);padding:3px 8px;border-radius:3px}
.hero{padding:72px 0 56px;border-bottom:1px solid var(--rule)}
.margin{font:12px/1.6 var(--mono);color:var(--muted);padding-top:14px}
.margin b{display:block;color:var(--ink);font-weight:600;margin-bottom:6px}
h1{font:400 76px/1.0 var(--serif);letter-spacing:-.025em;margin:0 0 28px}
h1 i{color:var(--ink2)}
h1 s{text-decoration-thickness:2px;text-decoration-color:var(--fail);color:var(--muted)}
.lede{font:400 22px/1.5 var(--serif);color:var(--ink2);max-width:660px;margin:0 0 34px}
.cmd{display:inline-flex;align-items:stretch;border:1px solid var(--ink);font:500 15px var(--mono);background:var(--card)}
.cmd span{padding:12px 18px}
.cmd .p{color:var(--muted);padding-right:0}
.cmd button{border:0;border-left:1px solid var(--ink);background:var(--ink);color:var(--paper);font:500 13px var(--mono);padding:0 18px;cursor:pointer;min-width:74px}
.hero .facts{margin-top:44px}
section{padding:72px 0;border-bottom:1px solid var(--rule)}
.sec{font:500 12px/1.5 var(--mono);color:var(--muted);padding-top:12px}
.sec b{display:block;color:var(--ink);font-size:13px;margin-bottom:2px;font-weight:600}
h2{font:400 44px/1.1 var(--serif);letter-spacing:-.02em;margin:0 0 18px;max-width:820px}
h2 i{color:var(--muted)}
.body{font:400 19px/1.55 var(--serif);color:var(--ink2);max-width:680px;margin:0 0 36px}
figure{margin:0}
figcaption{font:12.5px/1.6 var(--mono);color:var(--muted);margin-top:14px;max-width:780px}
figcaption b{color:var(--ink);font-weight:600}
.run{background:var(--card);border:1px solid var(--rule);display:grid;grid-template-columns:1fr 300px}
.run .term-body{padding:20px 22px;min-height:600px;border-right:1px solid var(--hair);overflow:hidden}
.side{padding:20px 22px;color:var(--ink2)}
.side h4{font:600 11px var(--mono);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin:0 0 10px}
.side dl{margin:0 0 24px;display:grid;grid-template-columns:auto 1fr;gap:6px 14px}
.side dt{color:var(--muted);font:12px var(--mono)}
.side dd{margin:0;font:12.5px var(--mono);color:var(--ink)}
.spark{display:flex;gap:3px;align-items:flex-end;height:48px;margin:6px 0 6px;border-bottom:1px solid var(--rule)}
.spark i{flex:1;background:var(--ink2)}
.pipe svg{width:100%;height:auto;display:block}
.pipe svg .s{stroke:var(--ink)} .pipe svg .f{fill:var(--ink)} .pipe svg .mu{fill:var(--muted)}
.stages{display:grid;grid-template-columns:repeat(7,1fr);border-top:1px solid var(--rule);margin-top:8px}
.stage{padding:14px 16px 0 0;font:13.5px/1.45 var(--sans);color:var(--ink2)}
.stage b{display:block;font:600 12px var(--mono);color:var(--ink);margin-bottom:4px}
.stage em{font-style:normal;font:11px/1.5 var(--mono);color:var(--muted);display:block;margin-top:6px}
.inv{border-top:2px solid var(--ink);border-bottom:2px solid var(--ink)}
.invr{display:grid;grid-template-columns:52px 1fr 1.1fr 250px;gap:24px;padding:18px 0;border-bottom:1px solid var(--hair);align-items:baseline}
.invr:last-child{border-bottom:0}
.invr .i{font:500 13px var(--mono);color:var(--muted)}
.invr h3{font:400 20px/1.3 var(--serif);margin:0}
.invr p{margin:0;font-size:14.5px;color:var(--ink2)}
.invr code{font:12.5px var(--mono)}
.invr .where{font:12px/1.5 var(--mono);color:var(--accent)}
.invr .where a{text-decoration:none}
.prgrid{display:grid;grid-template-columns:1fr 330px;gap:48px;margin-top:30px}
.prdoc{background:#fff;border:1px solid var(--rule);font:14px/1.55 -apple-system,"Segoe UI",sans-serif;color:#1f2328}
.prdoc .h{padding:14px 20px;border-bottom:1px solid #d1d9e0;font-weight:600;font-size:15px}
.prdoc .h span{color:#59636e;font-weight:400}
.prdoc .b{padding:18px 20px}
.prdoc .res{font:12.5px var(--mono);border:1px solid #d1d9e0;background:#f6f8fa;padding:8px 12px;display:flex;gap:16px;flex-wrap:wrap}
.prdoc .res b{color:#1f6f43} .prdoc .res b.fail{color:#b3261e}
.prdoc h4{font-size:14px;margin:18px 0 8px}
.prdoc table{width:100%;border-collapse:collapse;font-size:13px}
.prdoc th,.prdoc td{border:1px solid #d1d9e0;padding:6px 10px;text-align:left;vertical-align:top}
.prdoc th{background:#f6f8fa;font-weight:600}
.prdoc code{font:12px var(--mono);background:rgba(129,139,152,.14);padding:.1em .35em;border-radius:4px}
.bc{font:600 11.5px var(--mono);color:#1f3fd1;white-space:nowrap}
.q{border-left:3px solid #d4a72c;background:#fff8c5;padding:8px 12px;font-size:13px;margin-bottom:6px}
.annot{font:400 17px/1.5 var(--serif);color:var(--ink2)}
.annot ol{padding:0;margin:0;list-style:none;counter-reset:a}
.annot li{counter-increment:a;padding:0 0 24px 40px;position:relative}
.annot li::before{content:counter(a,lower-alpha);position:absolute;left:0;top:2px;font:500 12px/22px var(--mono);width:24px;height:24px;border:1px solid var(--ink);border-radius:50%;text-align:center}
.annot b{font:500 15px var(--sans);color:var(--ink);display:block;margin-bottom:2px}
.closing{padding:88px 0 56px}
.closing h2{font-size:54px;max-width:920px;margin-bottom:30px}
footer{display:grid;grid-template-columns:180px 1fr 1fr 1fr;column-gap:48px;padding:28px 0 56px;border-top:1px solid var(--ink);font:13px/1.9 var(--mono);color:var(--muted)}
footer b{color:var(--ink);font-weight:500}
footer a{text-decoration:none}
@media (prefers-color-scheme: dark){ :root:not(.light){ --paper:#141410; --ink:#efece3; --ink2:#cfcabd; --muted:#8f8a7c; --rule:#38362f; --hair:#2a2924; --card:#1b1b16; --lnum:#5a574e; --pass:#5cbf86; --fail:#ef6b5f; --accent:#8ea2ff; } }
@media (max-width: 900px){
  .page{padding:0 20px} .grid{grid-template-columns:1fr} .margin,.sec{padding-bottom:16px}
  h1{font-size:48px} h2{font-size:32px} .closing h2{font-size:36px} header nav{display:none}
  .facts{flex-wrap:wrap} .fact{flex:1 1 40%;margin-bottom:12px}
  .run{grid-template-columns:1fr} .run .term-body{min-height:0;overflow-x:auto;border-right:0;border-bottom:1px solid var(--hair)}
  .stages{grid-template-columns:1fr 1fr} .invr{grid-template-columns:40px 1fr} .invr p,.invr .where{grid-column:2}
  .prgrid{grid-template-columns:1fr} .row{grid-template-columns:1fr} .row .s{text-align:left}
  .bt .ci{width:90px} footer{grid-template-columns:1fr 1fr}
}
</style></head>
<body><div class="page">

<header>
  <a class="mark" href="./">${MARK} landbump</a>
  <span class="ver">v${esc(pkg.version)} · MIT</span>
  <nav><a href="#method">Method</a><a href="#benchmark">Benchmark</a><a href="#invariants">Invariants</a><a href="${gh}/blob/main/docs/SPEC.md">Docs</a><a href="${gh}">GitHub ↗</a></nav>
</header>

<div class="hero grid">
  <div class="margin"><b>An upgrade agent</b>Open source.<br>Runs in your CI,<br>with your own<br>Anthropic key.</div>
  <div>
    <h1>Dependabot <s>bumps</s> the version.<br><i>landbump lands it.</i></h1>
    <p class="lede">It reads every changelog and migration guide between two versions, maps each breaking change to the lines it touches in your code, fixes them in small verified steps, and opens one pull request that cites its reasons.</p>
    <div class="cmd"><span class="p">$</span><span>${NPX} upgrade react@19 --dry-run</span><button type="button" data-copy="${NPX} upgrade react@19 --dry-run">copy</button></div>
    <div class="facts">${factsHtml}</div>
  </div>
</div>

<section class="grid">
  <div class="sec"><b>§1</b>A run</div>
  <figure>
    <div class="run">
      <div class="term-body" id="term">${linesHtml()}</div>
      <div class="side">
        <h4>This run</h4>
        <dl><dt>repo</dt><dd>${esc(demo.repo)}</dd><dt>from → to</dt><dd>${esc(run.from)} → ${esc(run.to)}</dd><dt>model</dt><dd>${esc(run.model)}</dd><dt>turns</dt><dd>${run.turns} / ${budget.maxTurns}</dd><dt>checks</dt><dd>${run.checkRuns} / ${budget.maxCheckRuns}</dd><dt>cost</dt><dd>${usd(run.costUsd)} / ${usd(budget.maxCostUsd)}</dd></dl>
        ${trend.length > 1 ? `<h4>Type errors, per check</h4><div class="spark">${spark}</div><div class="mono" style="font-size:11px;color:var(--muted)">${trend[0]} → ${trend.at(-1)} across ${trend.length} typechecks</div>` : ''}
        <h4 style="margin-top:24px">Sources read</h4>
        <div class="mono" style="font-size:12px;line-height:1.75">${sourceList}</div>
      </div>
    </div>
    <figcaption><b>Fig. 1</b> — A complete run, ${esc(demo.figure1Caption)} Replayed from its own log (<a href="${gh}/blob/main/bench/results/featured.json">featured.json</a>); time compressed, nothing edited.</figcaption>
  </figure>
</section>

<section class="grid">
  <div class="sec"><b>§2</b>The problem</div>
  <div>
    <h2>The bump is the easy part. <i>Everything after it is where upgrades stall.</i></h2>
    <p class="body">Bots change the lockfile. When the version is a major, CI goes red and the pull request is rebased every week until someone has a free afternoon. The six ways this fails are in the <a href="${gh}/blob/main/docs/SPEC.md">spec</a>; this is the most common.</p>
    <figure>
      ${timelineHtml}
      <figcaption><b>Fig. 2</b> — ${esc(demo.figure2Caption)}</figcaption>
    </figure>
  </div>
</section>

<section class="grid" id="method">
  <div class="sec"><b>§3</b>Method</div>
  <div>
    <h2>Read, locate, plan, edit, verify. <i>The model decides; it does not execute.</i></h2>
    <p class="body">Locating call sites is deterministic. The model reads, plans and edits; every command it can cause is one a person named in the config.</p>
    <figure class="pipe">
      <svg viewBox="0 0 1000 150" role="img" aria-label="Pipeline: detect, collect, locate, plan, edit, check, one PR">
        <g font-family="Geist Mono, monospace" font-size="12">
          <g class="s" stroke-width="1" fill="none">
            <rect x="0.5" y="40" width="118" height="44"/><rect x="140" y="40" width="118" height="44"/><rect x="280" y="40" width="118" height="44" stroke-dasharray="3 3"/>
            <rect x="420" y="40" width="118" height="44"/><rect x="560" y="40" width="118" height="44" stroke-width="2"/><rect x="700" y="40" width="118" height="44" stroke-width="2"/><rect x="860" y="40" width="138" height="44"/>
            <path d="M118 62H140M258 62H280M398 62H420M538 62H560M678 62H700M818 62H860"/>
            <path d="M759 84 V118 H619 V90"/><path d="M613 96 L619 86 L625 96"/>
          </g>
          <g class="f"><text x="59" y="66" text-anchor="middle">detect</text><text x="199" y="66" text-anchor="middle">collect</text><text x="339" y="66" text-anchor="middle">locate</text>
          <text x="479" y="66" text-anchor="middle">plan</text><text x="619" y="66" text-anchor="middle" font-weight="600">edit</text><text x="759" y="66" text-anchor="middle" font-weight="600">check</text><text x="929" y="66" text-anchor="middle">one PR</text></g>
          <g class="mu" font-size="11"><text x="689" y="138" text-anchor="middle">loop on failure, within budget</text><text x="339" y="28" text-anchor="middle">no model</text><text x="199" y="28" text-anchor="middle">cached</text><text x="689" y="28" text-anchor="middle">one commit per breaking change</text></g>
        </g>
      </svg>
      <div class="stages">
        <div class="stage"><b>1 detect</b>From a version, an advisory, a red bot PR, or a schedule.</div>
        <div class="stage"><b>2 collect</b>Release notes, changelogs, migration guides, codemods.<em>registry.npmjs.org · api.github.com</em></div>
        <div class="stage"><b>3 locate</b>Each breaking change → <span class="mono">file:line</span>, then checked against the compiler's errors after the bump.</div>
        <div class="stage"><b>4 plan</b>Config and types, then source, then tests. <span class="mono">--dry-run</span> stops here.</div>
        <div class="stage"><b>5 edit</b>One step, one commit, named after its cause.</div>
        <div class="stage"><b>6 check</b>install · typecheck · lint · test, until green.</div>
        <div class="stage"><b>7 PR</b>Changes, gaps, what did not apply, cost.</div>
      </div>
      <figcaption><b>Fig. 3</b> — The pipeline. Dashed: no model involved. Bold: the loop, bounded by cost, turns, check runs and time.</figcaption>
    </figure>
  </div>
</section>

<section class="grid" id="benchmark">
  <div class="sec"><b>§4</b>Benchmark</div>
  <div>
    <h2>Measured, <i>never claimed.</i></h2>
    <p class="body">Each upgrade runs several times on a pinned sample repo with a real test suite. A run passes only if every configured check is green, the test guard passes, and the test count did not drop. Bars are 95% Wilson intervals: with this few runs they are wide, and they say so.</p>
    <figure>
      ${benchTable(true)}
      <figcaption><b>Table 1</b> — ${esc(summary.model)}, ${runsText}, landbump ${esc(summary.landbump)}. Generated from <a href="${gh}/tree/main/bench/results">bench/results/</a>; reproduce with <span class="mono">npm run bench</span>. A number you cannot re-run is not on this page.</figcaption>
    </figure>
  </div>
</section>

<section class="grid" id="invariants">
  <div class="sec"><b>§5</b>Invariants</div>
  <div>
    <h2>What it will never do, <i>and the code that makes sure.</i></h2>
    <p class="body">An instruction to a model is a hope. Each of these is enforced outside the model, and each has a test.</p>
    <div class="inv">
      <div class="invr"><span class="i">I-1</span><h3>Push to your default branch.</h3><p>Branches and pull requests only. Never a force-push. Never a merge: there is no merge call in the code, and a test checks that.</p><span class="where"><a href="${gh}/blob/main/src/git/push.ts">src/git/push.ts</a><br>refuses before git runs</span></div>
      <div class="invr"><span class="i">I-2</span><h3>Run a command you did not write.</h3><p>The model has no shell. It asks for a check by name; the name maps to your config.</p><span class="where"><a href="${gh}/blob/main/src/tools/run-check.ts">src/tools/run-check.ts</a></span></div>
      <div class="invr"><span class="i">I-3</span><h3>Weaken a test to pass.</h3><p>A deleted test, <code>.skip</code>, <code>.only</code>, a loosened matcher, a lower test count, a changed test script or runner config: the run fails.</p><span class="where"><a href="${gh}/blob/main/src/guard/test-guard.ts">src/guard/test-guard.ts</a><br>runs as its own CI step</span></div>
      <div class="invr"><span class="i">I-4</span><h3>Spend past its budget.</h3><p>Cost, turns, check runs, minutes. At the limit it stops and opens a draft.</p><span class="where"><a href="${gh}/blob/main/src/budget.ts">src/budget.ts</a><br>stops before the call</span></div>
      <div class="invr"><span class="i">I-5</span><h3>Hand your secrets to a check.</h3><p>Checks get an empty home and no tokens, git never runs a hook they install, and where Linux allows it, every check but install runs with no network.</p><span class="where"><a href="${gh}/blob/main/src/sandbox/env.ts">src/sandbox/env.ts</a></span></div>
      <div class="invr"><span class="i">I-6</span><h3>Call a red run green.</h3><p>A run that did not pass opens as a draft titled <i>needs a person</i>, failures first.</p><span class="where"><a href="${gh}/blob/main/src/pr/open.ts">src/pr/open.ts</a></span></div>
    </div>
  </div>
</section>

<section class="grid">
  <div class="sec"><b>§6</b>The output</div>
  <div>
    <h2>A pull request you can review <i>in five minutes.</i></h2>
    <div class="prgrid">
      <figure>
        ${prDoc}
        <figcaption><b>Fig. 4</b> — The pull request from Fig. 1, as opened: <a href="${esc(demo.prUrl)}">${esc(demo.prRepo)}#${esc(demo.prNumber)}</a>.</figcaption>
      </figure>
      <div class="annot">
        <ol>
          <li><b>Every edit has a cause</b>Each change names the breaking change behind it and cites the source.</li>
          <li><b>Gaps are stated</b>Behaviour choices are left to you, marked, never guessed.</li>
          <li><b>Negative results are kept</b>What it checked and found not to apply, so silence never means "forgot".</li>
          <li><b>Cost is on the page</b>Dollars, turns and minutes, on every pull request.</li>
        </ol>
      </div>
    </div>
  </div>
</section>

<div class="closing grid">
  <div class="sec"><b>§7</b>Start</div>
  <div>
    <h2>Begin with a dry run. <i>Nothing is touched until you say so.</i></h2>
    <div class="cmd"><span class="p">$</span><span>${NPX} upgrade &lt;package&gt; --dry-run</span><button type="button" data-copy="${NPX} upgrade &lt;package&gt; --dry-run">copy</button></div>
  </div>
</div>
<footer>
  <span><b>landbump</b></span>
  <span><b>Use</b><br><a href="${gh}#quick-start">CLI</a><br><a href="${gh}#in-ci">GitHub Action</a><br><a href="${gh}/blob/main/docs/SPEC.md#4-where-it-runs">Take over bot PRs</a></span>
  <span><b>Read</b><br><a href="${gh}/blob/main/docs/SPEC.md">Spec</a><br><a href="${gh}/tree/main/bench/results">Benchmark data</a><br><a href="#invariants">Invariants</a></span>
  <span><b>Project</b><br><a href="${gh}">GitHub ↗</a><br><a href="${gh}/blob/main/LICENSE">MIT licence</a><br>Your key, your CI</span>
</footer>
</div>
<script>
const LINES = ${JSON.stringify(lines).replace(/</g, '\\u003c')};
document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'copied'; } catch { b.textContent = 'select'; }
  setTimeout(() => (b.textContent = 'copy'), 1600);
}));
// Replay Fig. 1 once it is on screen; the static log above is what shows without script.
const term = document.getElementById('term');
if (!matchMedia('(prefers-reduced-motion: reduce)').matches && 'IntersectionObserver' in window) {
  let started = false;
  new IntersectionObserver((es) => {
    if (started || !es.some((e) => e.isIntersecting)) return;
    started = true;
    let i = 0;
    const tick = () => {
      if (i === 0) term.innerHTML = '';
      if (i < LINES.length) {
        const [k, x] = LINES[i++];
        const d = document.createElement('div'); d.className = 'tl tl-' + k; d.textContent = x || ' '; term.appendChild(d);
        setTimeout(tick, k === 'cmd' ? 900 : k === 'bad' ? 1000 : 260);
      } else { i = 0; setTimeout(tick, 5000); }
    };
    tick();
  }, { threshold: 0.3 }).observe(term);
}
</script>
</body></html>`;
writeFileSync(join(root, 'docs/index.html'), landing);
writeFileSync(join(root, 'docs/.nojekyll'), '');

// ── README figures, light and dark ─────────────────────────────────────────
const figPage = (theme, body, width) => `<!doctype html><html class="${theme}"><head>${head('fig')}<style>${css}
body{background:transparent;width:${width}px;margin:0}
.card{background:var(--paper);border:1px solid var(--rule);color:var(--ink)}
.hero{padding:44px 48px 34px}
.hero .top{display:flex;align-items:center;gap:10px;font:600 16px var(--mono);padding-bottom:18px;border-bottom:1px solid var(--ink);margin-bottom:34px}
.hero .top span{margin-left:auto;font:400 12px var(--mono);color:var(--muted)}
.hero h1{font:400 58px/1.02 var(--serif);letter-spacing:-.025em;margin:0 0 18px}
.hero h1 i{color:var(--ink2)} .hero h1 s{text-decoration-color:var(--fail);text-decoration-thickness:2px;color:var(--muted)}
.hero p{font:400 19px/1.5 var(--serif);color:var(--ink2);max-width:700px;margin:0 0 28px}
.hero .fact{padding:14px 18px 0 0;margin-right:18px}
.hero .fact .k{font-size:10.5px} .hero .fact .v{font-size:27px} .hero .fact .v small{font-size:12px}
.fig{padding:26px 30px 22px}
.fig .cap{font:11.5px/1.5 var(--mono);color:var(--muted);margin-top:14px}
.fig .cap b{color:var(--ink)}
.fig .row{grid-template-columns:130px 1fr 210px;gap:18px;padding:13px 0}
.fig .row .t{font-size:12px} .fig .row .e{font-size:16.5px} .fig .row .s{font-size:12px}
.fig .bt th{font-size:11.5px;padding:10px 10px 8px 0} .fig .bt td{font-size:14.5px;padding:11px 10px 11px 0} .fig .bt td.m{font-size:13px} .fig .ci{width:150px}
.mark svg path{stroke:var(--ink)} .mark svg circle{fill:var(--pass)}
.run{background:var(--card);border:1px solid var(--rule)}
.run .bar{display:flex;justify-content:space-between;font:11.5px var(--mono);color:var(--muted);padding:10px 18px;border-bottom:1px solid var(--hair)}
.run .term-body{padding:16px 18px;font-size:12.5px;line-height:1.72;height:var(--h)}
</style></head><body>${body}</body></html>`;

const heroBody = `<div class="card hero"><div class="top mark">${MARK} landbump <span>an upgrade agent · v${esc(pkg.version)} · MIT</span></div>
<h1>Dependabot <s>bumps</s> the version.<br><i>landbump lands it.</i></h1>
<p>It reads every changelog and migration guide between two versions, maps each breaking change to the lines it touches, fixes them in small verified steps, and opens one pull request that cites its reasons.</p>
<div class="facts">${factsHtml}</div></div>`;
const timelineBody = `<div class="card fig">${timelineHtml}<div class="cap"><b>Fig. 2</b> — ${esc(demo.figure2Caption)}</div></div>`;
const benchBody = `<div class="card fig">${benchTable(false)}<div class="cap"><b>Table 1</b> — ${esc(summary.model)}, ${runsText}. 95% Wilson intervals. A number you cannot re-run is not in this table.</div></div>`;

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const page = await browser.newPage({ deviceScaleFactor: 2 });
async function shot(name, body, width = 946) {
  for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 400 });
    await page.setContent(figPage(theme, body, width), { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    const el = await page.$('body > *');
    await el.screenshot({ path: join(root, `docs/img/${name}${theme === 'dark' ? '-dark' : ''}.png`), omitBackground: true });
  }
}
await shot('hero', heroBody);
await shot('timeline', timelineBody);
await shot('benchmark', benchBody);

// ── run.gif: Fig. 1, replayed from the run's own log ───────────────────────
function decodePng(buf) {
  // Enough PNG for Chromium screenshots: 8-bit RGB/RGBA, not interlaced.
  let p = 8, w = 0, h = 0, ct = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('ascii', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); ct = data[9]; }
    if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  const bpp = ct === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const out = new Uint8Array(w * h * 4);
  const stride = w * bpp;
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0, b = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[x] = v & 255;
    }
    for (let x = 0; x < w; x++) { out[(y * w + x) * 4] = cur[x * bpp]; out[(y * w + x) * 4 + 1] = cur[x * bpp + 1]; out[(y * w + x) * 4 + 2] = cur[x * bpp + 2]; out[(y * w + x) * 4 + 3] = 255; }
    prev = cur;
  }
  return { w, h, data: out };
}
const gifPage = await browser.newPage({ deviceScaleFactor: 1 });
const gifW = 946;
const termH = Math.max(420, Math.ceil(lines.length * 12.5 * 1.72) + 34);
await gifPage.setViewportSize({ width: gifW, height: termH + 60 });
const frameBody = (n) => `<div class="run" style="--h:${termH}px"><div class="bar"><span>${esc(demo.repo)} · ${esc(run.model)}</span><span>replayed from its log · time ×${Math.max(1, Math.round(run.ms / 1000 / Math.max(1, lines.length * 0.5)))}</span></div><div class="term-body">${linesHtml(n)}</div></div>`;
const frames = [];
for (let n = 1; n <= lines.length; n++) {
  await gifPage.setContent(figPage('light', frameBody(n), gifW), { waitUntil: n === 1 ? 'networkidle' : 'load' });
  if (n === 1) await gifPage.evaluate(() => document.fonts.ready);
  const el = await gifPage.$('body > *');
  frames.push(decodePng(await el.screenshot()));
}
const last = frames.at(-1);
const palette = quantize(last.data, 64);
const gif = GIFEncoder();
// The first frame is the finished run, held: a viewer that shows only the first
// frame (a paused GIF, reduced motion, a preview) sees the whole run, not an empty
// terminal. Then it replays line by line.
gif.writeFrame(applyPalette(last.data, palette), last.w, last.h, { palette, delay: 4000, repeat: 0 });
lines.forEach(([kind], i) => {
  const f = frames[i];
  const delay = i === lines.length - 1 ? 5000 : kind === 'cmd' ? 900 : kind === 'bad' ? 1100 : kind === 'dim' && !lines[i][1] ? 150 : 380;
  gif.writeFrame(applyPalette(f.data, palette), f.w, f.h, { delay });
});
gif.finish();
writeFileSync(join(root, 'docs/img/run.gif'), gif.bytes());
await browser.close();

// ── README.md ──────────────────────────────────────────────────────────────
const tpl = read('site/README.template.md');
const steps = run.steps.filter((s) => s.status === 'done');
const prTable = [
  '| Cause | Change | Files |',
  '|---|---|---|',
  ...steps.map((s) => {
    const bc = run.breakingChanges.find((b) => b.id === s.bc);
    const n = bc && cites.has(bc.sourceUrl) ? ` <sup>${cites.get(bc.sourceUrl)}</sup>` : '';
    return `| \`${s.bc}\` ${s.title.replace(/\|/g, '\\|')}${n} | ${s.summary.replace(/\|/g, '\\|').replace(/\n/g, ' ')} | ${s.files.length} · [${(s.commit ?? '').slice(0, 7)}](${demo.prUrl}/commits/${s.commit}) |`;
  }),
].join('\n');
const vars = {
  VERSION: pkg.version,
  NPX,
  NPM_URL: published ? 'https://www.npmjs.com/package/landbump' : 'https://github.com/ktaleb/landbump/releases',
  NPM_LABEL: published ? 'npm' : 'version',
  RUNS_TEXT_CAP: runsText.charAt(0).toUpperCase() + runsText.slice(1),
  BENCH_BADGE: `${t.passed}/${t.runs}`,
  BENCH_COLOR: t.runs && t.passed / t.runs >= 0.8 ? '1f6f43' : 'b08800',
  RUNS_TEXT: runsText,
  MODEL: summary.model,
  FIG1_CAPTION: demo.figure1Caption,
  PR_TITLE: `Upgrade ${run.pkg} ${run.from} → ${run.to}`,
  PR_URL: demo.prUrl,
  PR_REF: `${demo.prRepo}#${demo.prNumber}`,
  PR_CHECKS: run.checks.map((c) => `\`${c.after === 'pass' ? '✓' : '✗'} ${c.name}${c.name === 'test' && c.passedAfter != null ? ' ' + c.passedAfter : ''}\``).join(' ') + (run.guard ? ` \`${run.guard.ok ? '✓' : '✗'} guard\`` : ''),
  PR_TABLE: prTable.split('\n').map((l) => `> ${l}`).join('\n'),
  PR_NOT_DONE: failed.length ? `> **Not done — needs a decision.** ${failed.map((s) => `\`${s.bc}\` ${s.title} — ${s.summary}`).join(' · ')}<br>\n` : '',
  PR_NOT_APPLIED: notApplied.length ? `> **Checked, did not apply.** ${notApplied.join(' · ')}<br>\n` : '',
  PR_FOOT: `${[...cites].map(([url, n]) => `${n} ${run.sources.find((s) => s.url === url).title}`).join(' · ')}${cites.size ? ' · ' : ''}${usd(run.costUsd)} · ${run.turns} turns · ${dur(run.ms)}`,
};
let readme = tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => {
  if (!(k in vars)) throw new Error(`README template: unknown {{${k}}}`);
  return vars[k];
});
writeFileSync(join(root, 'README.md'), readme);
console.log('wrote docs/index.html, docs/img/{hero,timeline,benchmark}[-dark].png, docs/img/run.gif, README.md');
