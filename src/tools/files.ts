import { resolve, relative, sep } from 'node:path';
import picomatch from 'picomatch';

/** Files the agent may never read: they hold secrets. */
const NO_READ = ['**/.env', '**/.env.*', '**/*.pem', '**/*.key', '**/.npmrc', '**/.yarnrc.yml', '**/id_rsa*', '**/.git/**', '**/.landbump/**'];
/** Files the agent may never write: CI, our own config, lockfiles (changed only by the package manager), VCS, build output. */
const NO_WRITE = [
  ...NO_READ,
  '.github/**',
  'landbump.config.json',
  '**/package-lock.json',
  '**/pnpm-lock.yaml',
  '**/yarn.lock',
  '**/node_modules/**',
  '**/dist/**',
];

export class PathRefused extends Error {}

export function confine(root: string, path: string): { abs: string; rel: string } {
  if (typeof path !== 'string' || !path || path.includes('\0')) throw new PathRefused('A path is required.');
  const abs = resolve(root, path);
  const rel = relative(root, abs);
  if (rel === '' || rel.startsWith('..') || resolve(root, rel) !== abs) throw new PathRefused(`Outside the repository: ${path}`);
  return { abs, rel: rel.split(sep).join('/') };
}

export function makeGuards(extraProtected: string[] = []) {
  const noRead = picomatch(NO_READ, { dot: true });
  const noWrite = picomatch([...NO_WRITE, ...extraProtected], { dot: true });
  return {
    assertReadable(rel: string) {
      if (noRead(rel)) throw new PathRefused(`Not readable by landbump: ${rel}`);
    },
    assertWritable(rel: string) {
      if (noWrite(rel)) throw new PathRefused(`Protected path, landbump will not edit it: ${rel}`);
    },
  };
}
