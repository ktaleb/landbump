import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import picomatch from 'picomatch';

/** Files the agent may never read: they hold secrets. */
const NO_READ = ['**/.env', '**/.env.*', '**/*.pem', '**/*.key', '**/.npmrc', '**/.yarnrc.yml', '**/id_rsa*', '**/.git/**', '**/.git', '**/.landbump/**'];
/** Files no commit of landbump's may contain a change to, whoever made it: CI, our own config, VCS, secrets. */
const NO_COMMIT = [...NO_READ, '.github/**', 'landbump.config.json'];
/**
 * Files the agent may never write: the above, lockfiles (changed only by the package
 * manager), build output, and the test runner's configuration (a config can switch
 * tests off without touching a test file).
 */
const NO_WRITE = [
  ...NO_COMMIT,
  '**/package-lock.json',
  '**/pnpm-lock.yaml',
  '**/yarn.lock',
  '**/node_modules/**',
  '**/dist/**',
];
/** Writable only when the upgrade is of the test runner itself (its config may have to change). */
export const TEST_RUNNER_CONFIG = [
  '**/vitest.config.*',
  '**/vitest.workspace.*',
  '**/vite.config.*',
  '**/jest.config.*',
  '**/.mocharc*',
  '**/ava.config.*',
  '**/playwright.config.*',
  '**/karma.conf.*',
];

export class PathRefused extends Error {}

/** The real path of a file that may not exist yet: its nearest existing ancestor, resolved, plus the rest. */
function realish(p: string): string {
  let head = p;
  const tail: string[] = [];
  while (!existsSync(head)) {
    const up = dirname(head);
    if (up === head) return p;
    tail.unshift(head.slice(up.length).replace(/^[\\/]/, ''));
    head = up;
  }
  return resolve(realpathSync.native(head), ...tail);
}

/**
 * A path the model names must stay inside the repository: no "..", no other drive,
 * no absolute path, and no symlink that leads out (resolved before the check).
 */
export function confine(root: string, path: string): { abs: string; rel: string } {
  if (typeof path !== 'string' || !path || path.includes('\0')) throw new PathRefused('A path is required.');
  if (isAbsolute(path) || /^[a-zA-Z]:/.test(path)) throw new PathRefused(`Use a path relative to the repository: ${path}`);
  const realRoot = realpathSync.native(root);
  const abs = resolve(realRoot, path);
  const rel = relative(realRoot, abs);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new PathRefused(`Outside the repository: ${path}`);
  const real = realish(abs);
  const realRel = relative(realRoot, real);
  if (realRel === '' || realRel.startsWith('..') || isAbsolute(realRel)) throw new PathRefused(`Outside the repository (through a link): ${path}`);
  return { abs: real, rel: realRel.split(sep).join('/') };
}

// Case-insensitive: on Windows and macOS ".GIT/hooks" and ".Env" are the same files as ".git/hooks" and ".env".
const opts = { dot: true, nocase: true };

export const TEST_RUNNERS = ['vitest', 'jest', 'mocha', 'ava', '@playwright/test', 'karma'];

export function makeGuards(extraProtected: string[] = [], upgradingTestRunner = false) {
  const noRead = picomatch(NO_READ, opts);
  const noWrite = picomatch([...NO_WRITE, ...(upgradingTestRunner ? [] : TEST_RUNNER_CONFIG), ...extraProtected], opts);
  const noCommit = picomatch([...NO_COMMIT, ...extraProtected], opts);
  return {
    assertReadable(rel: string) {
      if (noRead(rel)) throw new PathRefused(`Not readable by landbump: ${rel}`);
    },
    assertWritable(rel: string) {
      if (noWrite(rel)) throw new PathRefused(`Protected path, landbump will not edit it: ${rel}`);
    },
    /** For files a check or install changed on disk: these never go into a commit. */
    committable(rel: string): boolean {
      return !noCommit(rel);
    },
  };
}

/** package.json keys that decide what runs or which tests run. The model may not change them. */
const RUN_KEYS = ['scripts', 'config', 'husky', 'simple-git-hooks', 'lint-staged', 'pre-commit'];
const RUNNER_KEYS = ['jest', 'vitest', 'mocha', 'ava', 'c8', 'nyc'];

/**
 * Lifecycle scripts (pretest, postinstall, prepare …) run automatically with every
 * check and install, so a script the model wrote would be a command the model wrote.
 */
export function assertPackageJsonEdit(before: string, after: string, upgradingTestRunner = false): void {
  let a: Record<string, unknown>;
  let b: Record<string, unknown>;
  try {
    a = JSON.parse(before);
    b = JSON.parse(after);
  } catch {
    throw new PathRefused('package.json must stay valid JSON.');
  }
  for (const key of [...RUN_KEYS, ...(upgradingTestRunner ? [] : RUNNER_KEYS)]) {
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
      throw new PathRefused(`landbump will not change "${key}" in package.json: it decides what runs. Change dependencies with set_dependencies.`);
    }
  }
}
