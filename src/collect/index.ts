import { fetchJson, fetchText, htmlToText } from './fetch.js';
import { majorsCrossed, type PackageInfo } from './npm.js';
import { guideFor } from './registry.js';
import { clip, compareSemver, majorOf } from '../util.js';

export interface Source {
  kind: 'release' | 'changelog' | 'guide';
  title: string;
  url: string;
  text: string;
}

/**
 * Everything the model reads about the upgrade, in one place, from allowlisted
 * hosts only: GitHub releases between the two versions, the CHANGELOG at the
 * target tag, and the migration guides in the shipped registry.
 */
export async function collectSources(info: PackageInfo, from: string, to: string, budgetChars = 220_000): Promise<Source[]> {
  const sources: Source[] = [];
  for (const major of majorsCrossed(from, to)) {
    for (const url of guideFor(info.name, major)?.guides ?? []) {
      try {
        const r = await fetchText(url, { accept: 'text/html', maxAgeHours: 24 * 7 });
        if (r.status < 400) sources.push({ kind: 'guide', title: `${info.name} ${major} migration guide`, url, text: htmlToText(r.text) });
      } catch {
        /* a guide that cannot be read is listed as missing in the PR, not fatal */
      }
    }
  }

  const repo = info.repository;
  if (repo) {
    const releases = await githubReleases(repo.owner, repo.repo, info.name, from, to);
    sources.push(...releases);
    if (releases.length === 0 || majorOf(to) > majorOf(from)) {
      const cl = await changelog(repo.owner, repo.repo, repo.directory, info.name, to, from);
      if (cl) sources.push(cl);
    }
  }

  // Guides first (they are written for upgraders), then release notes newest-major first.
  let left = budgetChars;
  const out: Source[] = [];
  for (const s of sources) {
    if (left <= 2000) break;
    const text = clip(s.text, Math.min(left, s.kind === 'guide' ? 90_000 : 40_000));
    out.push({ ...s, text });
    left -= text.length;
  }
  return out;
}

async function githubReleases(owner: string, repo: string, pkg: string, from: string, to: string): Promise<Source[]> {
  const out: Source[] = [];
  for (let page = 1; page <= 5; page++) {
    const { data } = await fetchJson<any[]>(`https://api.github.com/repos/${owner}/${repo}/releases?per_page=100&page=${page}`, { accept: 'application/vnd.github+json' });
    if (!data || data.length === 0) break;
    for (const rel of data) {
      const v = versionFromTag(rel.tag_name, pkg);
      if (!v || rel.draft) continue;
      if (compareSemver(v, from) <= 0 || compareSemver(v, to) > 0) continue;
      if (v.includes('-')) continue;
      // Breaking changes are announced in the new majors' minor releases; patches are noise.
      if (majorOf(v) <= majorOf(from) || !v.endsWith('.0')) continue;
      if (!rel.body || rel.body.trim().length < 300) continue;
      out.push({ kind: 'release', title: `${pkg} ${v} release notes`, url: rel.html_url, text: rel.body });
    }
    if (data.length < 100) break;
  }
  // Majors (x.0.0) first: that is where breaking changes are announced.
  return out.sort((a, b) => Number(/ \d+\.0\.0 /.test(b.title)) - Number(/ \d+\.0\.0 /.test(a.title)));
}

/** Monorepos tag as "pkg@1.2.3" or "@scope/pkg@1.2.3"; single repos as "v1.2.3". */
export function versionFromTag(tag: string, pkg: string): string | undefined {
  const t = tag.trim();
  if (t.startsWith(pkg + '@')) return t.slice(pkg.length + 1).replace(/^v/, '');
  if (t.includes('@') && !t.startsWith('v')) return undefined; // another package in the monorepo
  const m = /^v?(\d+\.\d+\.\d+(?:-[\w.]+)?)$/.exec(t);
  return m?.[1];
}

async function changelog(owner: string, repo: string, dir: string | undefined, pkg: string, to: string, from: string): Promise<Source | undefined> {
  const prefix = dir ? dir.replace(/^\.\/?/, '').replace(/\/?$/, '/') : '';
  for (const ref of [`v${to}`, `${pkg}@${to}`, 'HEAD']) {
    for (const name of ['CHANGELOG.md', 'History.md', 'HISTORY.md', 'CHANGES.md']) {
      const url = `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(ref)}/${prefix}${name}`;
      const r = await fetchText(url, { maxAgeHours: 24 * 7 }).catch(() => undefined);
      if (r && r.status === 200 && r.text.length > 200) {
        return { kind: 'changelog', title: `${pkg} ${name}`, url, text: sliceChangelog(r.text, from, to) };
      }
    }
  }
  return undefined;
}

/** Keep the part of a changelog between the target version's heading and the current version's. */
export function sliceChangelog(text: string, from: string, to: string): string {
  const lines = text.split('\n');
  const heading = (v: string) => lines.findIndex((l) => /^(#{1,3}|\d)/.test(l.trim()) && l.includes(v));
  const start = Math.max(0, heading(to));
  const end = heading(from);
  return lines.slice(start, end > start ? end : undefined).join('\n');
}
