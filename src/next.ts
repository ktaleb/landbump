import { readPackageJson } from './config.js';
import { packageInfo } from './collect/npm.js';
import { guideFor } from './collect/registry.js';
import { importSites } from './agent/locate.js';
import { setCacheDir } from './collect/fetch.js';
import { majorOf } from './util.js';
import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';

export interface Candidate {
  pkg: string;
  current: string;
  latest: string;
  majorsBehind: number;
  importSites: number;
  guide: boolean;
  dev: boolean;
}

/**
 * The upgrade most worth doing next: a major behind, with a guide landbump
 * knows, touching the fewest files first — small, explainable PRs before big ones.
 */
export async function nextUpgrades(root: string, limit = 60): Promise<Candidate[]> {
  setCacheDir(join(root, '.landbump', 'cache'));
  const json = readPackageJson(root);
  const deps: [string, string, boolean][] = [
    ...Object.entries((json.dependencies ?? {}) as Record<string, string>).map(([k, v]) => [k, v, false] as [string, string, boolean]),
    ...Object.entries((json.devDependencies ?? {}) as Record<string, string>).map(([k, v]) => [k, v, true] as [string, string, boolean]),
  ].filter(([, v]) => /^[\^~]?\d/.test(v));
  const out: Candidate[] = [];
  for (const [pkg, range, dev] of deps.slice(0, limit)) {
    const installed = join(root, 'node_modules', pkg, 'package.json');
    const current = existsSync(installed) ? JSON.parse(readFileSync(installed, 'utf8')).version : range.replace(/^[\^~]/, '');
    let latest: string;
    try {
      latest = (await packageInfo(pkg)).latest;
    } catch {
      continue;
    }
    const behind = majorOf(latest) - majorOf(current);
    if (!(behind > 0)) continue;
    out.push({ pkg, current, latest, majorsBehind: behind, importSites: await importSites(root, pkg), guide: !!guideFor(pkg, majorOf(current) + 1), dev });
  }
  return out.sort((a, b) => Number(b.guide) - Number(a.guide) || a.importSites - b.importSites || b.majorsBehind - a.majorsBehind);
}
