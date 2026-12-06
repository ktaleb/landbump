import { fetchJson } from './fetch.js';
import { readPackageJson } from '../config.js';

export interface AdvisoryTarget {
  ghsa: string;
  summary: string;
  severity: string;
  pkg: string;
  /** The smallest version that fixes it. */
  fixedIn: string;
  url: string;
}

/**
 * `--fix-advisory GHSA-…`: the advisory names the package and the first patched
 * version; landbump upgrades to exactly that, breaking changes included.
 */
export async function advisoryTarget(root: string, ghsa: string): Promise<AdvisoryTarget> {
  if (!/^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/i.test(ghsa)) throw new Error(`Not a GitHub advisory id: ${ghsa}`);
  const { status, data } = await fetchJson<any>(`https://api.github.com/advisories/${ghsa}`, { accept: 'application/vnd.github+json' });
  if (!data) throw new Error(`Advisory ${ghsa} not found (HTTP ${status}).`);
  const json = readPackageJson(root);
  const deps = { ...json.dependencies, ...json.devDependencies } as Record<string, string>;
  const vulns = (data.vulnerabilities ?? []).filter((v: any) => v.package?.ecosystem === 'npm' && deps[v.package.name]);
  if (!vulns.length) throw new Error(`${ghsa} does not affect a direct dependency of this project.`);
  const v = vulns.find((x: any) => x.first_patched_version) ?? vulns[0];
  if (!v.first_patched_version) throw new Error(`${ghsa} has no patched version of ${v.package.name} yet.`);
  return { ghsa: data.ghsa_id, summary: data.summary, severity: data.severity, pkg: v.package.name, fixedIn: v.first_patched_version, url: data.html_url };
}
