import { execFile } from '../util.js';

export class GitError extends Error {}

export async function git(cwd: string, args: string[], input?: string): Promise<string> {
  const r = await execFile('git', args, { cwd, input, timeoutMs: 120_000 });
  if (r.code !== 0) throw new GitError(`git ${args.join(' ')} failed: ${r.stderr.trim() || r.stdout.trim()}`);
  return r.stdout;
}

export async function tryGit(cwd: string, args: string[]): Promise<string | undefined> {
  const r = await execFile('git', args, { cwd, timeoutMs: 120_000 });
  return r.code === 0 ? r.stdout : undefined;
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
export async function commitAll(cwd: string, message: string): Promise<string | undefined> {
  await git(cwd, ['add', '-A']);
  if ((await git(cwd, ['diff', '--cached', '--name-only'])).trim() === '') return undefined;
  await git(cwd, ['-c', 'user.name=landbump', '-c', 'user.email=landbump@users.noreply.github.com', 'commit', '-q', '-F', '-'], message);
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
