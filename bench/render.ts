// Turns bench/results/runs.jsonl into bench/results/summary.json, the one file the
// README table, the landing page and the figures read.
import { existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const lines = existsSync(join(root, 'bench/results/runs.jsonl'))
  ? readFileSync(join(root, 'bench/results/runs.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  : [];

/** 95% Wilson interval for k successes in n trials. */
function wilson(k: number, n: number): [number, number] {
  if (n === 0) return [0, 1];
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - m) / d), Math.min(1, (c + m) / d)];
}
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

// Pass = every check green, the test guard held, and no fewer tests passed.
const passed = (l: any) => l.allChecks && l.guardOk && (l.testsBefore === null || (l.testsAfter ?? -1) >= l.testsBefore);

const planned = [
  ['react-19', 'React 18 → 19'],
  ['eslint-9', 'ESLint 8 → 9'],
  ['express-5', 'Express 4 → 5'],
  ['next-15', 'Next.js 14 → 15'],
  ['jest-vitest', 'Jest → Vitest'],
  ['typescript-5', 'TypeScript 4.9 → 5.x'],
  ['tailwind-4', 'Tailwind CSS 3 → 4'],
];
const present = new Set(readdirSync(join(root, 'bench/cases')));
const cases = planned.map(([id, title]) => {
  const runs = lines.filter((l) => l.case === id);
  const k = runs.filter(passed).length;
  return {
    id,
    title,
    measured: present.has(id!) && runs.length > 0,
    runs: runs.length,
    passed: k,
    rate: runs.length ? k / runs.length : null,
    ci: runs.length ? wilson(k, runs.length) : null,
    medianCostUsd: median(runs.map((r) => r.costUsd).filter((x) => x !== null)),
    medianMs: median(runs.map((r) => r.ms)),
    medianTurns: median(runs.map((r) => r.turns).filter((x) => x !== null)),
    testsWeakened: runs.filter((r) => !r.guardOk && r.allChecks).length,
    breakingChanges: median(runs.map((r) => r.breakingChanges)),
  };
});
const k = lines.filter(passed).length;
const summary = {
  generatedAt: new Date().toISOString(),
  landbump: lines.at(-1)?.landbump ?? null,
  model: lines.at(-1)?.model ?? null,
  total: {
    runs: lines.length,
    passed: k,
    rate: lines.length ? k / lines.length : null,
    ci: wilson(k, lines.length),
    medianCostUsd: median(lines.map((r) => r.costUsd).filter((x) => x !== null)),
    medianMs: median(lines.map((r) => r.ms)),
    testsWeakened: lines.filter((r) => !r.guardOk && r.allChecks).length,
  },
  cases,
};
writeFileSync(join(root, 'bench/results/summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary.total), cases.map((c) => `${c.id} ${c.passed}/${c.runs}`).join(' · '));
