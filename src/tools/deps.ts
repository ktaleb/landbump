import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeDependencies, type Config, type DependencyChange } from '../config.js';
import { checkEnv } from '../sandbox/env.js';
import { execShell } from '../util.js';

/** Set several dependency versions together, then run one install. Returns the install's exit code and output. */
export async function applyDependencies(cwd: string, config: Config, changes: DependencyChange[]): Promise<{ code: number; output: string; command: string }> {
  const file = join(cwd, 'package.json');
  const text = readFileSync(file, 'utf8');
  const indent = /^\{\r?\n([ \t]+)"/.exec(text)?.[1] ?? '  ';
  const next = writeDependencies(JSON.parse(text), changes);
  writeFileSync(file, JSON.stringify(next, null, indent) + (text.endsWith('\n') ? '\n' : ''));
  const command = config.checks.install ?? (config.packageManager === 'npm' ? 'npm install --no-audit --no-fund' : `${config.packageManager} install`);
  const r = await execShell(command, { cwd, env: checkEnv(), timeoutMs: 15 * 60_000 });
  if (r.code !== 0) writeFileSync(file, text); // a refused install leaves package.json as it was
  return { code: r.code, output: r.stdout + '\n' + r.stderr, command };
}

export function describeChanges(changes: DependencyChange[]): string {
  return changes.map((c) => `${c.name}@${c.version}`).join(' ');
}
