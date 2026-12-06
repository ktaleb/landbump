import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Tool } from '../agent/model.js';
import { addCommand, removeCommand, readPackageJson, type CheckName, type Config } from '../config.js';
import { confine, makeGuards, assertPackageJsonEdit } from './files.js';
import { runCheck, configuredChecks, type CheckResult } from './run-check.js';
import { runSandboxed } from '../sandbox/env.js';
import { clip, execFile, execShell } from '../util.js';
import { applyDependencies, describeChanges } from './deps.js';
import type { Codemod } from '../collect/registry.js';
import { BudgetExceeded, type BudgetMeter } from '../budget.js';
import type { RunLog } from '../log.js';

export interface ToolContext {
  cwd: string;
  config: Config;
  meter: BudgetMeter;
  log: RunLog;
  codemods: Codemod[];
  checkResults: CheckResult[];
  filesTouched: Set<string>;
  codemodsRun: string[];
  /** The upgrade is of the test runner itself: its config files may change (the guard still reports them). */
  upgradingTestRunner?: boolean;
}

export type ToolOutcome =
  | { kind: 'result'; content: string; isError?: boolean }
  | { kind: 'step_done'; summary: string }
  | { kind: 'cannot_do'; reason: string };

const str = { type: 'string' } as const;
const nullableInt = { type: ['integer', 'null'] } as const;

function tool(name: string, description: string, properties: Record<string, unknown>): Tool {
  return {
    name,
    description,
    input_schema: { type: 'object', additionalProperties: false, required: Object.keys(properties), properties } as Tool['input_schema'],
    strict: true,
    eager_input_streaming: true,
  } as Tool;
}

export function toolDefinitions(config: Config, codemods: Codemod[]): Tool[] {
  const checks = configuredChecks(config);
  const tools: Tool[] = [
    tool('read_file', 'Read a file in the repository. Line numbers are 1-based; pass null for the whole file.', { path: str, startLine: nullableInt, endLine: nullableInt }),
    tool('list_files', 'List tracked files under a directory ("." for the root).', { dir: str }),
    tool('search', 'Search tracked files with an extended regular expression (git grep -E). Returns file:line:text.', { pattern: str, path: { type: ['string', 'null'] } }),
    tool('edit_file', 'Replace oldText with newText in a file. oldText must occur exactly once; include enough context to make it unique.', { path: str, oldText: str, newText: str }),
    tool('write_file', 'Create a file, or replace a whole file. Prefer edit_file for changes to existing files.', { path: str, content: str }),
    tool('delete_file', 'Delete a file (for example a config file replaced by a new format).', { path: str }),
    tool('run_check', `Run one of the project's checks, as configured by a person, and get its output. Available: ${checks.join(', ')}.`, { name: { type: 'string', enum: checks } }),
    tool(
      'set_dependencies',
      'Set the versions of one or more dependencies together, then install once (this also updates the lockfile). Change packages whose peer ranges tie them together (for example react, react-dom and their @types) in ONE call: one at a time, the package manager refuses each change while the others are still on the old version. Each keeps its section; dev applies only to a package not yet listed.',
      { packages: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'version', 'dev'], properties: { name: str, version: str, dev: { type: 'boolean' } } } } },
    ),
    tool('remove_dependency', 'Remove a dependency with the package manager.', { name: str }),
    tool('step_done', 'Call when the current step is finished. Give a one-sentence summary of what changed, for the PR.', { summary: str }),
    tool('cannot_do', 'Call when the current step cannot be completed safely. Give the reason, for the PR. Do not weaken tests or skip checks to avoid calling this.', { reason: str }),
  ];
  if (codemods.length) {
    tools.push(tool('run_codemod', `Run a known codemod for this upgrade. Available: ${codemods.map((c) => `${c.id} (${c.description})`).join('; ')}.`, { id: { type: 'string', enum: codemods.map((c) => c.id) } }));
  }
  return tools;
}

class BadInput extends Error {}
function need(input: Record<string, unknown>, key: string, type: 'string' | 'boolean' | 'int?' | 'string?'): any {
  const v = input[key];
  if (type === 'string' && typeof v !== 'string') throw new BadInput(`"${key}" must be a string`);
  if (type === 'boolean' && typeof v !== 'boolean') throw new BadInput(`"${key}" must be true or false`);
  if (type === 'int?' && v !== null && v !== undefined && !Number.isInteger(v)) throw new BadInput(`"${key}" must be an integer or null`);
  if (type === 'string?' && v !== null && v !== undefined && typeof v !== 'string') throw new BadInput(`"${key}" must be a string or null`);
  return v;
}

/** Validate and run one tool call. Every input is checked here: eager streaming can deliver a truncated object. */
export async function runTool(ctx: ToolContext, name: string, raw: unknown): Promise<ToolOutcome> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { kind: 'result', content: 'INVALID_JSON: tool input must be an object', isError: true };
  const input = raw as Record<string, unknown>;
  const guards = makeGuards(ctx.config.protectedPaths, ctx.upgradingTestRunner);
  try {
    switch (name) {
      case 'read_file': {
        const { abs, rel } = confine(ctx.cwd, need(input, 'path', 'string'));
        guards.assertReadable(rel);
        if (!existsSync(abs)) return { kind: 'result', content: `No such file: ${rel}`, isError: true };
        const lines = readFileSync(abs, 'utf8').split('\n');
        const start = Math.max(1, need(input, 'startLine', 'int?') ?? 1);
        const end = Math.min(lines.length, need(input, 'endLine', 'int?') ?? lines.length);
        const body = lines.slice(start - 1, end).map((l, i) => `${String(start + i).padStart(5)}  ${l}`).join('\n');
        return { kind: 'result', content: clip(`${rel} (lines ${start}-${end} of ${lines.length})\n${body}`, 60_000) };
      }
      case 'list_files': {
        const { rel } = need(input, 'dir', 'string') === '.' ? { rel: '.' } : confine(ctx.cwd, input.dir as string);
        const r = await execFile('git', ['ls-files', '--', rel], { cwd: ctx.cwd });
        const files = r.stdout.split('\n').filter((f) => f && !f.startsWith('node_modules/'));
        return { kind: 'result', content: files.slice(0, 500).join('\n') + (files.length > 500 ? `\n… ${files.length - 500} more` : '') || '(none)' };
      }
      case 'search': {
        const pattern = need(input, 'pattern', 'string');
        if (pattern.length > 300) throw new BadInput('pattern too long');
        const path = need(input, 'path', 'string?');
        const scope = path ? [confine(ctx.cwd, path).rel] : [];
        const r = await execFile('git', ['grep', '-n', '-I', '-E', '-e', pattern, '--', ...scope, ':!node_modules', ':!**/*.lock', ':!package-lock.json'], { cwd: ctx.cwd });
        if (r.code > 1) return { kind: 'result', content: `git grep could not read the pattern: ${r.stderr.trim()}`, isError: true };
        const lines = r.stdout.split('\n').filter(Boolean);
        return { kind: 'result', content: lines.length ? clip(lines.slice(0, 200).join('\n'), 30_000) + (lines.length > 200 ? `\n… ${lines.length - 200} more matches` : '') : 'No matches.' };
      }
      case 'edit_file': {
        const { abs, rel } = confine(ctx.cwd, need(input, 'path', 'string'));
        guards.assertWritable(rel);
        const oldText = need(input, 'oldText', 'string');
        const newText = need(input, 'newText', 'string');
        if (!existsSync(abs)) return { kind: 'result', content: `No such file: ${rel}`, isError: true };
        const text = readFileSync(abs, 'utf8');
        const crlf = text.includes('\r\n');
        const norm = crlf ? text.replace(/\r\n/g, '\n') : text;
        const n = norm.split(oldText).length - 1;
        if (n === 0) return { kind: 'result', content: `oldText not found in ${rel}. Read the file again; whitespace must match exactly.`, isError: true };
        if (n > 1) return { kind: 'result', content: `oldText occurs ${n} times in ${rel}; include more context so it is unique.`, isError: true };
        let next = norm.replace(oldText, () => newText);
        if (crlf) next = next.replace(/\n/g, '\r\n');
        if (/(^|\/)package\.json$/i.test(rel)) assertPackageJsonEdit(text, next, ctx.upgradingTestRunner);
        writeFileSync(abs, next);
        ctx.filesTouched.add(rel);
        return { kind: 'result', content: `Edited ${rel}.` };
      }
      case 'write_file': {
        const { abs, rel } = confine(ctx.cwd, need(input, 'path', 'string'));
        guards.assertWritable(rel);
        const content = need(input, 'content', 'string');
        if (/(^|\/)package\.json$/i.test(rel)) assertPackageJsonEdit(existsSync(abs) ? readFileSync(abs, 'utf8') : '{}', content, ctx.upgradingTestRunner);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, content);
        ctx.filesTouched.add(rel);
        return { kind: 'result', content: `Wrote ${rel}.` };
      }
      case 'delete_file': {
        const { abs, rel } = confine(ctx.cwd, need(input, 'path', 'string'));
        guards.assertWritable(rel);
        if (!existsSync(abs)) return { kind: 'result', content: `No such file: ${rel}`, isError: true };
        rmSync(abs);
        ctx.filesTouched.add(rel);
        return { kind: 'result', content: `Deleted ${rel}.` };
      }
      case 'run_check': {
        const check = need(input, 'name', 'string') as CheckName;
        if (!configuredChecks(ctx.config).includes(check)) throw new BadInput(`Unknown check "${check}"`);
        const res = await runCheck(check, ctx.cwd, ctx.config, ctx.meter);
        ctx.checkResults.push(res);
        ctx.log.dim(`    run_check ${check} → ${res.ok ? 'pass' : 'fail'}${res.typeErrors !== undefined ? ` (${res.typeErrors} type errors)` : ''}`);
        return { kind: 'result', content: `${check}: ${res.ok ? 'PASSED' : `FAILED (exit ${res.code})`}\n${res.output}` };
      }
      case 'set_dependencies': {
        const list = input.packages;
        if (!Array.isArray(list) || !list.length || list.length > 20) throw new BadInput('"packages" must be a list of 1 to 20 packages');
        const changes = list.map((p) => {
          if (!p || typeof p !== 'object') throw new BadInput('each package must be an object');
          return { name: need(p, 'name', 'string'), version: need(p, 'version', 'string'), dev: need(p, 'dev', 'boolean') };
        });
        ctx.meter.assert('check');
        ctx.meter.addCheckRun();
        let r;
        try {
          r = await applyDependencies(ctx.cwd, ctx.config, changes);
        } catch (e) {
          throw new BadInput((e as Error).message);
        }
        ctx.log.dim(`    set ${describeChanges(changes)} → ${r.code === 0 ? 'ok' : 'failed'}`);
        return { kind: 'result', content: `set ${describeChanges(changes)} in package.json, then ${r.command}\nexit ${r.code}${r.code ? ' (package.json put back)' : ''}\n${clip(r.output, 8000)}`, isError: r.code !== 0 };
      }
      case 'remove_dependency': {
        const pkg = need(input, 'name', 'string');
        const deps = readPackageJson(ctx.cwd);
        if (!deps.dependencies?.[pkg] && !deps.devDependencies?.[pkg]) return { kind: 'result', content: `${pkg} is not a dependency.`, isError: true };
        const cmd = removeCommand(ctx.config.packageManager, pkg);
        ctx.meter.assert('check');
        ctx.meter.addCheckRun();
        const r = await runSandboxed(cmd, { cwd: ctx.cwd, network: true, timeoutMs: 15 * 60_000 });
        return { kind: 'result', content: `${cmd}\nexit ${r.code}\n${clip(r.stdout + '\n' + r.stderr, 4000)}`, isError: r.code !== 0 };
      }
      case 'run_codemod': {
        const id = need(input, 'id', 'string');
        const mod = ctx.codemods.find((c) => c.id === id);
        if (!mod) throw new BadInput(`Unknown codemod "${id}"`);
        if (mod.needsFile && !existsSync(confine(ctx.cwd, mod.needsFile).abs)) return { kind: 'result', content: `${id} needs ${mod.needsFile}, which this project does not have.`, isError: true };
        ctx.meter.assert('check');
        ctx.meter.addCheckRun();
        const r = await runSandboxed(mod.command, { cwd: ctx.cwd, network: true, timeoutMs: 10 * 60_000 });
        ctx.log.dim(`    codemod ${id} → ${r.code === 0 ? 'ok' : 'failed'}`);
        if (r.code === 0) ctx.codemodsRun.push(id);
        return { kind: 'result', content: `${mod.command}\nexit ${r.code}\n${clip(r.stdout + '\n' + r.stderr, 8000)}`, isError: r.code !== 0 };
      }
      case 'step_done':
        return { kind: 'step_done', summary: need(input, 'summary', 'string') };
      case 'cannot_do':
        return { kind: 'cannot_do', reason: need(input, 'reason', 'string') };
      default:
        return { kind: 'result', content: `Unknown tool "${name}".`, isError: true };
    }
  } catch (err) {
    if (err instanceof BadInput) return { kind: 'result', content: `INVALID_JSON: ${err.message}`, isError: true };
    const e = err as Error;
    if (err instanceof BudgetExceeded) throw err;
    return { kind: 'result', content: e.message, isError: true };
  }
}
