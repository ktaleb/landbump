import { execFile } from '../util.js';
import type { BreakingChange } from './extract.js';

export interface Hit {
  file: string;
  line: number;
  text: string;
}

const SOURCE_GLOBS = ['*.ts', '*.tsx', '*.js', '*.jsx', '*.mjs', '*.cjs', '*.mts', '*.cts', '*.json', '*.vue', '*.svelte', '*.css', '*.scss', '.eslintrc*', '*.config.*'];
const EXCLUDE = [':!node_modules', ':!**/node_modules/**', ':!dist', ':!build', ':!.next', ':!coverage', ':!*.min.js', ':!package-lock.json', ':!pnpm-lock.yaml', ':!yarn.lock', ':!.landbump'];

/**
 * Deterministic: the model wrote the patterns, git grep finds the code. The
 * same repository always gives the same hits, and nothing is guessed.
 */
export async function locate(cwd: string, bc: BreakingChange, maxHits = 80): Promise<Hit[]> {
  const hits = new Map<string, Hit>();
  for (const pattern of bc.searchPatterns) {
    const r = await execFile('git', ['grep', '-n', '-I', '-E', '-e', pattern, '--', ...SOURCE_GLOBS, ...EXCLUDE], { cwd, timeoutMs: 60_000 });
    if (r.code > 1) continue; // 1 = no match; >1 = a pattern git cannot read
    for (const line of r.stdout.split('\n')) {
      const m = /^([^:]+):(\d+):(.*)$/.exec(line);
      if (!m) continue;
      const key = `${m[1]}:${m[2]}`;
      if (!hits.has(key)) hits.set(key, { file: m[1]!, line: Number(m[2]), text: m[3]!.trim().slice(0, 200) });
    }
  }
  let list = [...hits.values()];
  if (bc.needsImportOf && list.length) {
    const importers = await filesImporting(cwd, bc.needsImportOf);
    list = list.filter((h) => importers.has(h.file) || /\.json$|config|eslintrc/.test(h.file));
  }
  return list.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line).slice(0, maxHits);
}

export async function filesImporting(cwd: string, mod: string): Promise<Set<string>> {
  const esc = mod.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const pattern = `(from|require\\(|import\\()[[:space:]]*['"]${esc}(/[^'"]*)?['"]`;
  const r = await execFile('git', ['grep', '-l', '-E', '-e', pattern, '--', ...SOURCE_GLOBS, ...EXCLUDE], { cwd, timeoutMs: 60_000 });
  return new Set(r.stdout.split('\n').filter(Boolean));
}

/** How many files import the package at all: the "blast radius" `landbump next` ranks by. */
export async function importSites(cwd: string, mod: string): Promise<number> {
  return (await filesImporting(cwd, mod)).size;
}
