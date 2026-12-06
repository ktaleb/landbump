import { structured, type ModelOptions } from './model.js';
import type { BreakingChange } from './extract.js';
import type { Hit } from './locate.js';

export interface PlanStep {
  bc: string;
  action: 'change' | 'not-affected';
  reason: string;
  approach: string;
  files: string[];
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['steps'],
  properties: {
    steps: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['bc', 'action', 'reason', 'approach', 'files'],
        properties: {
          bc: { type: 'string' },
          action: { type: 'string', enum: ['change', 'not-affected'] },
          reason: { type: 'string' },
          approach: { type: 'string' },
          files: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
};

const SYSTEM = `You plan a dependency upgrade. You get the breaking changes and, for each, the lines in this project that a search found. Decide for each breaking change:
- action "change" when the project is affected and code must change; "not-affected" when the hits are false positives or there are none.
- reason: one sentence a reviewer can check ("3 calls to ReactDOM.render in src/").
- approach: how to change it in this project, specifically (one to three sentences).
- files: the files to change.
Order the "change" steps so each leaves the project closer to compiling: configuration and types before code that depends on them. Every breaking change appears exactly once.`;

export async function makePlan(opts: ModelOptions, pkg: string, from: string, to: string, bcs: BreakingChange[], hits: Map<string, Hit[]>): Promise<PlanStep[]> {
  const blocks = bcs.map((bc) => {
    const h = hits.get(bc.id) ?? [];
    const lines = h.length ? h.map((x) => `  ${x.file}:${x.line}: ${x.text}`).join('\n') : '  (no matches)';
    return `<breaking_change id="${bc.id}" area="${bc.area}" title="${bc.title}">\n${bc.summary}\nFix: ${bc.howToFix}\nSearch hits (${h.length}):\n${lines}\n</breaking_change>`;
  });
  const user = `Upgrade: ${pkg} ${from} → ${to}\n\n${blocks.join('\n\n')}\n\nWrite the plan.`;
  const out = await structured<{ steps: PlanStep[] }>(opts, SYSTEM, user, SCHEMA, 16_000);
  // Every BC exactly once, in the model's order, unknown ids dropped.
  const known = new Set(bcs.map((b) => b.id));
  const seen = new Set<string>();
  const steps = out.steps.filter((s) => known.has(s.bc) && !seen.has(s.bc) && seen.add(s.bc));
  for (const bc of bcs) if (!seen.has(bc.id)) steps.push({ bc: bc.id, action: 'not-affected', reason: 'Not covered by the plan.', approach: '', files: [] });
  return steps;
}
