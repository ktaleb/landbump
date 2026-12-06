import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from '../util.js';

/**
 * Every network read landbump makes goes through here. Hosts outside the
 * allowlist are refused, so release notes cannot point the run somewhere else.
 */
const BASE_HOSTS = new Set(['registry.npmjs.org', 'api.github.com', 'raw.githubusercontent.com', 'github.com']);
let extraHosts = new Set<string>();

export function allowHosts(hosts: string[]) {
  extraHosts = new Set([...extraHosts, ...hosts]);
}

export function isAllowed(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (BASE_HOSTS.has(u.hostname) || extraHosts.has(u.hostname));
  } catch {
    return false;
  }
}

let cacheDir: string | undefined;
export function setCacheDir(dir: string) {
  cacheDir = dir;
  mkdirSync(dir, { recursive: true });
}

let ghToken: string | undefined | null = null;
export async function githubToken(): Promise<string | undefined> {
  if (ghToken !== null) return ghToken;
  ghToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || undefined;
  if (!ghToken) {
    const r = await execFile('gh', ['auth', 'token'], { cwd: process.cwd(), timeoutMs: 10_000 });
    if (r.code === 0 && r.stdout.trim()) ghToken = r.stdout.trim();
  }
  return ghToken;
}

export class FetchRefused extends Error {}

export async function fetchText(url: string, opts: { accept?: string; maxAgeHours?: number } = {}): Promise<{ status: number; text: string }> {
  if (!isAllowed(url)) throw new FetchRefused(`Host not on the allowlist: ${url}`);
  const key = createHash('sha256').update(url + '|' + (opts.accept ?? '')).digest('hex').slice(0, 32);
  const file = cacheDir ? join(cacheDir, key + '.json') : undefined;
  if (file && existsSync(file)) {
    const hit = JSON.parse(readFileSync(file, 'utf8'));
    if (Date.now() - hit.at < (opts.maxAgeHours ?? 24) * 3_600_000) return { status: hit.status, text: hit.text };
  }
  const headers: Record<string, string> = { 'user-agent': 'landbump (+https://github.com/ktaleb/landbump)' };
  if (opts.accept) headers.accept = opts.accept;
  const host = new URL(url).hostname;
  if (host === 'api.github.com') {
    const t = await githubToken();
    if (t) headers.authorization = `Bearer ${t}`;
    headers['x-github-api-version'] = '2022-11-28';
  }
  let res: Response | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(30_000) });
      if (res.status < 500) break;
    } catch (err) {
      if (attempt === 2) throw err;
    }
    await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
  }
  if (!res) throw new Error(`No response from ${url}`);
  // A redirect may not leave the allowlist either.
  if (res.url && !isAllowed(res.url)) throw new FetchRefused(`Redirected off the allowlist: ${res.url}`);
  const text = await res.text();
  if (file && res.status < 500) writeFileSync(file, JSON.stringify({ at: Date.now(), status: res.status, text }));
  return { status: res.status, text };
}

export async function fetchJson<T = any>(url: string, opts: { accept?: string; maxAgeHours?: number } = {}): Promise<{ status: number; data: T | undefined }> {
  const r = await fetchText(url, { accept: opts.accept ?? 'application/json', maxAgeHours: opts.maxAgeHours });
  try {
    return { status: r.status, data: r.status < 400 ? JSON.parse(r.text) : undefined };
  } catch {
    return { status: r.status, data: undefined };
  }
}

/** Turn an HTML page into readable text: drop scripts, styles and tags, keep code and headings. */
export function htmlToText(html: string): string {
  const main = /<main[\s\S]*?<\/main>/i.exec(html)?.[0] ?? /<article[\s\S]*?<\/article>/i.exec(html)?.[0] ?? html;
  return main
    .replace(/<(script|style|nav|footer|header|svg)[\s\S]*?<\/\1>/gi, '')
    .replace(/<(h[1-6])[^>]*>/gi, '\n\n## ')
    .replace(/<(pre)[^>]*>/gi, '\n```\n')
    .replace(/<\/pre>/gi, '\n```\n')
    .replace(/<(br|\/p|\/li|\/div|\/tr|\/h[1-6])[^>]*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
