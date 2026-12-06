import { githubToken } from '../collect/fetch.js';

export class GitHubError extends Error {}

async function gh<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = await githubToken();
  if (!token) throw new GitHubError('No GitHub token. Set GITHUB_TOKEN, or run `gh auth login`.');
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'landbump',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new GitHubError(`GitHub ${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

export interface PullRequest {
  number: number;
  html_url: string;
  title: string;
  draft: boolean;
  state: string;
  user: { login: string };
  head: { ref: string; sha: string; repo: { full_name: string } | null };
  base: { ref: string; repo: { full_name: string } };
  body: string | null;
}

/**
 * I-6 lives in the caller: a run that is not green opens with draft: true. There
 * is no merge function in this file, or anywhere in landbump.
 */
export function openPullRequest(owner: string, repo: string, p: { title: string; head: string; base: string; body: string; draft: boolean }) {
  return gh<PullRequest>('POST', `/repos/${owner}/${repo}/pulls`, { ...p, maintainer_can_modify: true });
}

export function getPullRequest(owner: string, repo: string, n: number) {
  return gh<PullRequest>('GET', `/repos/${owner}/${repo}/pulls/${n}`);
}

export function commentOnIssue(owner: string, repo: string, n: number, body: string) {
  return gh<{ html_url: string }>('POST', `/repos/${owner}/${repo}/issues/${n}/comments`, { body });
}

export function findOpenPr(owner: string, repo: string, head: string) {
  return gh<PullRequest[]>('GET', `/repos/${owner}/${repo}/pulls?state=open&head=${encodeURIComponent(owner + ':' + head)}`);
}

export function updatePullRequest(owner: string, repo: string, n: number, p: { title?: string; body?: string }) {
  return gh<PullRequest>('PATCH', `/repos/${owner}/${repo}/pulls/${n}`, p);
}

export function parsePrUrl(url: string): { owner: string; repo: string; number: number } {
  const m = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url);
  if (!m) throw new Error(`Not a GitHub pull request URL: ${url}`);
  return { owner: m[1]!, repo: m[2]!, number: Number(m[3]) };
}

/** "Bump react from 18.3.1 to 19.1.0" (Dependabot), "Update dependency react to v19" (Renovate). */
export function parseBotTitle(title: string): { pkg: string; from?: string; to?: string } | undefined {
  const d = /bump (\S+) from (\S+) to (\S+)/i.exec(title);
  if (d) return { pkg: d[1]!, from: d[2], to: d[3] };
  const r = /update (?:dependency )?(\S+) to v?(\S+)/i.exec(title);
  if (r) return { pkg: r[1]!, to: r[2] };
  return undefined;
}

type Deps = { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

/**
 * The packages a bot PR bumped, read from package.json on both sides. Titles like
 * "Bump react and @types/react" or "Bump the react group with 3 updates" carry no
 * versions, and the file is the truth anyway.
 */
export function bumpedDependencies(base: Deps, head: Deps): { pkg: string; from: string; to: string }[] {
  const out: { pkg: string; from: string; to: string }[] = [];
  for (const key of ['dependencies', 'devDependencies'] as const) {
    for (const [pkg, to] of Object.entries(head[key] ?? {})) {
      const from = base[key]?.[pkg];
      if (from && from !== to) out.push({ pkg, from, to });
    }
  }
  return out;
}

/** Which bumped package the upgrade is about: the one the title names first, else the first that is not a type package. */
export function mainBump<T extends { pkg: string }>(title: string, bumped: T[]): T | undefined {
  const named = /bump (?:the )?(\S+)/i.exec(title)?.[1];
  return bumped.find((b) => b.pkg === named) ?? bumped.find((b) => !b.pkg.startsWith('@types/')) ?? bumped[0];
}

export function dispatchWorkflow(owner: string, repo: string, workflowFile: string, ref: string) {
  return gh<void>('POST', `/repos/${owner}/${repo}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`, { ref });
}
