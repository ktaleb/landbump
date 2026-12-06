import { structured, type ModelOptions } from './model.js';
import type { Source } from '../collect/index.js';

export interface BreakingChange {
  id: string; // BC-1 …
  title: string;
  major: number;
  summary: string;
  howToFix: string;
  /** Regexes (JavaScript syntax) that find code affected by this change. Run by git grep, never by a shell. */
  searchPatterns: string[];
  /** Only files that import this module are affected (null: any file). */
  needsImportOf: string | null;
  area: 'code' | 'types' | 'config' | 'runtime' | 'tests';
  sourceUrl: string;
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['breakingChanges'],
  properties: {
    breakingChanges: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'major', 'summary', 'howToFix', 'searchPatterns', 'needsImportOf', 'area', 'sourceUrl'],
        properties: {
          title: { type: 'string' },
          major: { type: 'integer' },
          summary: { type: 'string' },
          howToFix: { type: 'string' },
          searchPatterns: { type: 'array', items: { type: 'string' } },
          needsImportOf: { type: ['string', 'null'] },
          area: { type: 'string', enum: ['code', 'types', 'config', 'runtime', 'tests'] },
          sourceUrl: { type: 'string' },
        },
      },
    },
  },
};

const SYSTEM = `You read a package's release notes and migration guides and list the breaking changes a project upgrading between two versions has to act on.

For each breaking change give:
- title: a short name a developer would recognise ("ReactDOM.render removed").
- major: the major version that introduced it.
- summary: one or two sentences, what changed.
- howToFix: what to change in a codebase, concretely, in a few sentences. Include before/after code when the source has it.
- searchPatterns: JavaScript regular expressions that match code affected by the change, as specific as possible (match the API name, not common words). They are run with git grep -E over the project's source, so use POSIX ERE-compatible syntax: no lookarounds, no \\d (use [0-9]), no \\b (use [^A-Za-z0-9_] or anchors). An empty list means "cannot be found by search" (behaviour changes).
- needsImportOf: the module a file must import to be affected (for example "react-dom"), or null when any file can be.
- area: code, types, config, runtime (behaviour only) or tests.
- sourceUrl: the URL of the source that states it.

Only list changes the sources state. Do not list new features, deprecations that still work, or fixes. Merge duplicates. Order by how many projects they affect, most first.`;

export async function extractBreakingChanges(opts: ModelOptions, pkg: string, from: string, to: string, sources: Source[]): Promise<BreakingChange[]> {
  const docs = sources.map((s, i) => `<source index="${i + 1}" kind="${s.kind}" url="${s.url}" title="${s.title}">\n${s.text}\n</source>`).join('\n\n');
  const user = `${docs}\n\nThe project is upgrading ${pkg} from ${from} to ${to}. List the breaking changes it has to act on.`;
  const out = await structured<{ breakingChanges: Omit<BreakingChange, 'id'>[] }>(opts, SYSTEM, user, SCHEMA);
  return out.breakingChanges.map((bc, i) => ({ ...bc, id: `BC-${i + 1}`, searchPatterns: bc.searchPatterns.filter(validPattern) }));
}

/** A pattern from the model is data for git grep; it must be short and compile. */
export function validPattern(p: string): boolean {
  if (!p || p.length > 200) return false;
  try {
    new RegExp(p);
    return true;
  } catch {
    return false;
  }
}
