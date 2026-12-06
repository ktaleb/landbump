import { git, pushConfig } from './repo.js';

export class PushRefused extends Error {}

/**
 * I-1: landbump pushes one branch it made (or the bot branch it took over), as a
 * fast-forward. It never pushes the default branch, never force-pushes, and has
 * no code path that merges. This is the only function in the package that runs
 * `git push`; a unit test fails if another one appears.
 */
export async function pushBranch(cwd: string, branch: string, defaultBranch: string): Promise<void> {
  assertPushable(branch, defaultBranch);
  // No "+" refspec and no forcing: a branch that moved under us is refused by git itself.
  await git(cwd, ['push', '--porcelain', '--no-verify', 'origin', `HEAD:refs/heads/${branch}`], undefined, pushConfig());
}

const NEVER = new Set(['main', 'master', 'trunk', 'develop', 'production', 'release']);

export function assertPushable(branch: string, defaultBranch: string): void {
  if (!branch || branch === 'HEAD') throw new PushRefused('Refusing to push a detached HEAD.');
  if (branch === defaultBranch) throw new PushRefused(`Refusing to push the default branch (${defaultBranch}).`);
  if (NEVER.has(branch)) throw new PushRefused(`Refusing to push protected branch name "${branch}".`);
  if (branch.startsWith('+') || branch.includes(':') || branch.includes('..') || /\s/.test(branch)) {
    throw new PushRefused(`Refusing odd branch name "${branch}".`);
  }
}
