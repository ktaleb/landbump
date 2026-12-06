import { fetchJson } from './fetch.js';
import { compareSemver, isPrerelease, majorOf } from '../util.js';

export interface PackageInfo {
  name: string;
  versions: string[];
  latest: string;
  repository?: { owner: string; repo: string; directory?: string };
  peerDependencies(version: string): Record<string, string>;
  times: Record<string, string>;
}

export async function packageInfo(name: string): Promise<PackageInfo> {
  const url = `https://registry.npmjs.org/${name.replace('/', '%2F')}`;
  const { status, data } = await fetchJson<any>(url, { maxAgeHours: 6 });
  if (!data) throw new Error(`npm registry: ${name} not found (HTTP ${status})`);
  const versions = Object.keys(data.versions ?? {}).sort(compareSemver);
  const repoField = data.repository ?? data.versions?.[data['dist-tags']?.latest]?.repository;
  return {
    name,
    versions,
    latest: data['dist-tags']?.latest ?? versions.at(-1),
    repository: parseRepo(repoField),
    peerDependencies: (v) => data.versions?.[v]?.peerDependencies ?? {},
    times: data.time ?? {},
  };
}

export function parseRepo(field: any): PackageInfo['repository'] {
  const url: string | undefined = typeof field === 'string' ? field : field?.url;
  if (!url) return undefined;
  const m = /github\.com[/:]([^/]+)\/([^/#.]+)/.exec(url) ?? /^github:([^/]+)\/([^/#.]+)/.exec(url) ?? /^([\w-]+)\/([\w.-]+)$/.exec(url);
  if (!m) return undefined;
  return { owner: m[1]!, repo: m[2]!.replace(/\.git$/, ''), directory: typeof field === 'object' ? field.directory : undefined };
}

/** Resolve "19", "^19", "19.1", "latest", "next" or an exact version to a published, non-prerelease version. */
export function resolveTarget(info: PackageInfo, wanted: string | undefined): string {
  if (!wanted || wanted === 'latest') return info.latest;
  if (info.versions.includes(wanted)) return wanted;
  const w = wanted.replace(/^[\^~v]/, '');
  const parts = w.split('.');
  const matches = info.versions.filter((v) => !isPrerelease(v) && parts.every((p, i) => v.split('.')[i] === p));
  if (matches.length === 0) throw new Error(`No published ${info.name} version matches "${wanted}".`);
  return matches.at(-1)!;
}

/** Majors crossed between from and to, e.g. 17.0.2 → 19.1.0 gives [18, 19]. */
export function majorsCrossed(from: string, to: string): number[] {
  const out: number[] = [];
  for (let m = majorOf(from) + 1; m <= majorOf(to); m++) out.push(m);
  return out;
}
