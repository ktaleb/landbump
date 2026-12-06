import { spawn } from 'node:child_process';

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  ms: number;
}

/** Run a program with an argument list (no shell). Used for git and our own tooling. */
export function execFile(
  file: string,
  args: string[],
  opts: { cwd: string; env?: NodeJS.ProcessEnv; input?: string; timeoutMs?: number } = { cwd: process.cwd() },
): Promise<ExecResult> {
  return run(file, args, { ...opts, shell: false });
}

/**
 * Run a command line through the shell. Only ever called with a command a person
 * wrote (landbump.config.json, the shipped guide registry) — never with model text.
 */
export function execShell(
  command: string,
  opts: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<ExecResult> {
  return run(command, [], { ...opts, shell: true });
}

function run(
  file: string,
  args: string[],
  opts: { cwd: string; env?: NodeJS.ProcessEnv; input?: string; timeoutMs?: number; shell: boolean },
): Promise<ExecResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      shell: opts.shell,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let timer: NodeJS.Timeout | undefined;
    if (opts.timeoutMs) {
      timer = setTimeout(() => {
        stderr += `\n[landbump] killed after ${Math.round(opts.timeoutMs! / 1000)}s`;
        child.kill('SIGKILL');
      }, opts.timeoutMs);
    }
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    if (opts.input !== undefined) child.stdin.end(opts.input);
    else child.stdin.end();
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      resolve({ code: 127, stdout, stderr: stderr + String(err), ms: Date.now() - started });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr, ms: Date.now() - started });
    });
  });
}

/** Keep the start and the end of long output; the middle of a log is rarely the point. */
export function clip(text: string, maxChars = 12000): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.3);
  const tail = maxChars - head;
  return `${text.slice(0, head)}\n\n[… ${text.length - maxChars} characters omitted …]\n\n${text.slice(-tail)}`;
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${String(s % 60).padStart(2, '0')}s`;
}

export function formatUsd(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

export function majorOf(version: string): number {
  const m = /^(\d+)/.exec(version.replace(/^[^\d]*/, ''));
  return m ? Number(m[1]) : NaN;
}

/** Compare two plain semver strings (prerelease sorts before release). */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    const d = (pa.nums[i] ?? 0) - (pb.nums[i] ?? 0);
    if (d !== 0) return d;
  }
  if (pa.pre && !pb.pre) return -1;
  if (!pa.pre && pb.pre) return 1;
  return (pa.pre ?? '').localeCompare(pb.pre ?? '');
}

export function parseSemver(v: string): { nums: number[]; pre?: string } {
  const clean = v.trim().replace(/^v/, '');
  const [core, pre] = clean.split('-', 2);
  return { nums: (core ?? '').split('.').map((n) => Number(n) || 0), pre };
}

export function isPrerelease(v: string): boolean {
  return v.includes('-');
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
