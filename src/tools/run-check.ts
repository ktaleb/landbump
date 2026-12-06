import { CHECK_ORDER, type CheckName, type Config } from '../config.js';
import { checkEnv, canIsolateNetwork, withoutNetwork } from '../sandbox/env.js';
import { clip, execShell } from '../util.js';
import { parsePassedCount } from '../guard/test-guard.js';
import type { BudgetMeter } from '../budget.js';

export interface CheckResult {
  name: CheckName;
  ok: boolean;
  code: number;
  ms: number;
  output: string;
  typeErrors?: number;
  passed?: number;
  isolated: boolean;
}

/**
 * I-2: the model never writes a command. It names a check ("typecheck"); the
 * command is the one a person wrote in landbump.config.json, or the one inferred
 * from package.json scripts before the run started. Install keeps the network;
 * every other check runs without it where the OS allows (I-5).
 */
export async function runCheck(name: CheckName, cwd: string, config: Config, meter?: BudgetMeter): Promise<CheckResult> {
  const command = config.checks[name];
  if (!command) throw new Error(`No "${name}" check is configured.`);
  meter?.assert('check');
  meter?.addCheckRun();
  const isolate = name !== 'install' && config.isolateNetwork !== 'off' && (config.isolateNetwork === 'on' || (await canIsolateNetwork()));
  if (config.isolateNetwork === 'on' && !(await canIsolateNetwork())) {
    throw new Error('isolateNetwork is "on" but this machine cannot create a network namespace (unshare -rn).');
  }
  const r = await execShell(isolate ? withoutNetwork(command) : command, {
    cwd,
    env: checkEnv(),
    timeoutMs: name === 'install' ? 15 * 60_000 : 10 * 60_000,
  });
  const output = (r.stdout + (r.stderr ? '\n' + r.stderr : '')).replace(/\x1b\[[0-9;]*m/g, '');
  return {
    name,
    ok: r.code === 0,
    code: r.code,
    ms: r.ms,
    output: clip(output, 16_000),
    typeErrors: name === 'typecheck' ? countTypeErrors(output) : undefined,
    passed: name === 'test' ? parsePassedCount(output) : undefined,
    isolated: isolate,
  };
}

export function countTypeErrors(output: string): number {
  const found = (output.match(/error TS\d+/g) ?? []).length;
  if (found) return found;
  const m = /Found (\d+) errors?/.exec(output);
  return m ? Number(m[1]) : 0;
}

export function configuredChecks(config: Config): CheckName[] {
  return CHECK_ORDER.filter((c) => config.checks[c]);
}
