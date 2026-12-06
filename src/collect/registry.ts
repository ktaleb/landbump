import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Codemod {
  id: string;
  description: string;
  command: string;
  needsFile?: string;
}
export interface GuideEntry {
  guides: string[];
  companions: Record<string, string>;
  codemods: Codemod[];
}

let cached: { packages: Record<string, Record<string, GuideEntry>> } | undefined;

function registryPath(): string {
  // Works from src/ (tests), dist/ (bundle) and the published package.
  const here = dirname(fileURLToPath(import.meta.url));
  for (const p of [join(here, '../registry/guides.json'), join(here, '../../registry/guides.json'), join(here, 'registry/guides.json')]) {
    if (existsSync(p)) return p;
  }
  throw new Error('registry/guides.json not found next to landbump.');
}

export function registry() {
  cached ??= JSON.parse(readFileSync(registryPath(), 'utf8'));
  return cached!;
}

export function guideFor(pkg: string, major: number): GuideEntry | undefined {
  return registry().packages[pkg]?.[String(major)];
}

export function registryHosts(): string[] {
  const hosts = new Set<string>();
  for (const majors of Object.values(registry().packages)) {
    for (const entry of Object.values(majors)) for (const g of entry.guides) hosts.add(new URL(g).hostname);
  }
  return [...hosts];
}
