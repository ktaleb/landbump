import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { execFile } from '../util.js';

export class GitError extends Error {}

/**
 * Every git command landbump runs ignores the repository's hooks and filesystem
 * monitor. A check runs the project's code, and that code could install a hook
 * (git config core.hooksPath …) for landbump's own commit or push to run with its
 * token. gitFingerprint below catches the rest of what a check could change.
 */
let noHooks: string | undefined;
function safeConfig(): string[] {
  if (!noHooks) {
    noHooks = join(tmpdir(), `landbump-nohooks-${process.pid}`);
    mkdirSync(noHooks, { recursive: true });
  }
  return ['-c', `core.hooksPath=${noHooks}`, '-c', 'core.fsmonitor=false'];
}

export async function git(cwd: string, args: string[], input?: string, extra: string[] = []): Promise<string> {
  const r = await execFile('git', [...safeConfig(), ...extra, ...args], { cwd, input, timeoutMs: 120_000 });
  if (r.code !== 0) throw new GitError(`git ${args.join(' ')} failed: ${r.stderr.trim() || r.stdout.trim()}`);
  return r.stdout;
}

export async function tryGit(cwd: string, args: string[]): Promise<string | undefined> {
  const r = await execFile('git', [...safeConfig(), ...args], { cwd, timeoutMs: 120_000 });
  return r.code === 0 ? r.stdout : undefined;
}

/**
 * A fingerprint of the repository's own git configuration and hooks, taken before
 * the first check and compared before every commit and push. A check that changed
 * it (a filter, an alias, a hooks path, a remote URL) stops the run.
 */
export async function gitFingerprint(cwd: string): Promise<string> {
  const dirs = new Set<string>();
  for (const flag of ['--git-dir', '--git-common-dir']) {
    const d = (await git(cwd, ['rev-parse', flag])).trim();
    dirs.add(isAbsolute(d) ? d : join(cwd, d));
  }
  const h = createHash('sha256');
  for (const dir of [...dirs].sort()) {
    for (const f of ['config', 'config.worktree', 'info/attributes', 'commondir']) {
      const p = join(dir, f);
      h.update(p).update('\0').update(existsSync(p) ? readFileSync(p) : '').update('\0');
    }
    const hooks = join(dir, 'hooks');
    if (existsSync(hooks)) for (const f of readdirSync(hooks).sort()) h.update(`hook ${f} ${statSync(join(hooks, f)).size}\n`);
  }
  return h.digest('hex');
}

export class RepositoryTampered extends Error {}

export async function assertGitUnchanged(cwd: string, expected: string): Promise<void> {
  if ((await gitFingerprint(cwd)) !== expected) {
    throw new RepositoryTampered("The repository's git configuration or hooks changed during the run (a check or a script did it). landbump stopped before committing or pushing.");
  }
}

/**
 * The GitHub token a push uses is never left in .git/config while the project's
 * code runs. actions/checkout writes one there (persist-credentials); we take it
 * out at the start and hand it to the one push that needs it.
 */
const HEADER_KEY = 'http.https://github.com/.extraheader';
let pushHeader: string | undefined;
export async function takePushCredentials(cwd: string): Promise<() => Promise<void>> {
  const stored = (await tryGit(cwd, ['config', '--local', '--get-all', HEADER_KEY]))?.trim();
  const token = process.env.LANDBUMP_GITHUB_TOKEN;
  if (stored) {
    pushHeader = stored.split('\n')[0];
    await git(cwd, ['config', '--local', '--unset-all', HEADER_KEY]);
  } else if (token) {
    pushHeader = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;
  }
  return async () => {
    if (stored) await tryGit(cwd, ['config', '--local', HEADER_KEY, stored.split('\n')[0]!]);
  };
}

export function pushConfig(): string[] {
  return pushHeader ? ['-c', `${HEADER_KEY}=${pushHeader}`] : [];
}

export async function repoRoot(cwd: string): Promise<string> {
  return (await git(cwd, ['rev-parse', '--show-toplevel'])).trim();
}

export async function headSha(cwd: string): Promise<string> {
  return (await git(cwd, ['rev-parse', 'HEAD'])).trim();
}

export async function currentBranch(cwd: string): Promise<string> {
  return (await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
}

/** The branch the remote calls default: origin/HEAD, else main or master. */
export async function defaultBranch(cwd: string): Promise<string> {
  const sym = await tryGit(cwd, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  if (sym) return sym.trim().replace('refs/remotes/origin/', '');
  for (const b of ['main', 'master']) {
    if (await tryGit(cwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b}`])) return b;
    if (await tryGit(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`])) return b;
  }
  return 'main';
}

export async function isClean(cwd: string): Promise<boolean> {
  return (await git(cwd, ['status', '--porcelain'])).trim() === '';
}

export async function createBranch(cwd: string, name: string): Promise<void> {
  await git(cwd, ['switch', '-c', name]);
}

/** Commit everything, or nothing if the tree is unchanged. Returns the new sha or undefined. */
export async function commitAll(cwd: string, message: string, allowed: (path: string) => boolean = () => true): Promise<string | undefined> {
  await git(cwd, ['add', '-A']);
  const staged = (await git(cwd, ['diff', '--cached', '--name-only', '--no-renames'])).split('\n').filter(Boolean);
  const refused = staged.filter((p) => !allowed(p));
  if (refused.length) {
    await git(cwd, ['reset', '--quiet']);
    throw new RepositoryTampered(`A check or script changed files landbump never commits: ${refused.join(', ')}. landbump stopped before committing.`);
  }
  if (!staged.length) return undefined;
  await git(cwd, ['-c', 'user.name=landbump', '-c', 'user.email=landbump@users.noreply.github.com', 'commit', '-q', '--no-verify', '-F', '-'], message);
  return headSha(cwd);
}

export async function changedFiles(cwd: string, base: string): Promise<{ status: string; path: string; from?: string }[]> {
  const out = await git(cwd, ['diff', '--name-status', '-M', `${base}...HEAD`]);
  const rows: { status: string; path: string; from?: string }[] = [];
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const status = parts[0]!;
    if (status.startsWith('R') || status.startsWith('C')) rows.push({ status: status[0]!, from: parts[1], path: parts[2]! });
    else rows.push({ status, path: parts[1]! });
  }
  return rows;
}

export async function filesInCommit(cwd: string, sha: string): Promise<string[]> {
  const out = await git(cwd, ['show', '--name-only', '--format=', sha]);
  return out.split('\n').filter(Boolean);
}

export async function showFile(cwd: string, ref: string, path: string): Promise<string | undefined> {
  return tryGit(cwd, ['show', `${ref}:${path}`]);
}

export async function remoteSlug(cwd: string): Promise<{ owner: string; repo: string } | undefined> {
  const url = (await tryGit(cwd, ['remote', 'get-url', 'origin']))?.trim();
  if (!url) return undefined;
  const m = /github\.com[:/]([^/]+)\/(.+?)(\.git)?$/.exec(url);
  return m ? { owner: m[1]!, repo: m[2]! } : undefined;
}
