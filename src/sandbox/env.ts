import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile, execShell } from '../util.js';

/**
 * I-5: a check never sees your secrets. We build the child environment from an
 * allowlist instead of deleting known secrets, so a secret we never heard of is
 * still left out. HOME points at an empty directory of our own, so a check cannot
 * read ~/.npmrc, ~/.git-credentials or ~/.config/gh, and git inside a check reads
 * no global or system config (no credential helpers).
 */
const ALLOWED = new Set([
  'PATH', 'Path', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'SystemRoot', 'SYSTEMROOT', 'SystemDrive', 'windir', 'ComSpec', 'COMSPEC',
  'OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData',
  'CommonProgramFiles', 'LANG', 'LC_ALL', 'TERM', 'SHELL', 'USER', 'LOGNAME', 'CI', 'TZ',
  'NODE_OPTIONS', 'NODE_ENV', 'FORCE_COLOR', 'NO_COLOR', 'COREPACK_HOME', 'NVM_DIR', 'VOLTA_HOME', 'PNPM_HOME',
  'npm_config_registry',
]);

const SECRET_SHAPE = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION|PRIVATE)/i;

let sandboxHome: string | undefined;
function emptyHome(): string {
  if (!sandboxHome) {
    sandboxHome = join(tmpdir(), `landbump-home-${process.pid}`);
    mkdirSync(sandboxHome, { recursive: true });
    writeFileSync(join(sandboxHome, '.gitconfig'), '');
  }
  return sandboxHome;
}

export function checkEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(source)) {
    if (v === undefined) continue;
    if (!ALLOWED.has(k)) continue;
    if (SECRET_SHAPE.test(k)) continue;
    env[k] = v;
  }
  const home = emptyHome();
  env.HOME = home;
  env.USERPROFILE = home;
  env.XDG_CONFIG_HOME = join(home, '.config');
  env.APPDATA = join(home, 'AppData', 'Roaming');
  env.LOCALAPPDATA = join(home, 'AppData', 'Local');
  // The package cache holds downloads, not credentials: keep the real one so installs stay fast.
  env.npm_config_cache = source.npm_config_cache ?? join(homedir(), process.platform === 'win32' ? 'AppData/Local/npm-cache' : '.npm');
  env.npm_config_userconfig = join(home, '.npmrc');
  env.GIT_CONFIG_GLOBAL = join(home, '.gitconfig');
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.CI = env.CI ?? 'true';
  env.FORCE_COLOR = '0';
  env.NO_COLOR = '1';
  return env;
}

const probes = new Map<string, boolean>();
async function probe(args: string[]): Promise<boolean> {
  if (process.platform !== 'linux') return false;
  const key = args.join(' ');
  if (!probes.has(key)) probes.set(key, (await execFile('unshare', [...args, 'true'], { cwd: process.cwd(), timeoutMs: 5000 })).code === 0);
  return probes.get(key)!;
}

/** Linux only: can this user create a network namespace with nothing in it? */
export function canIsolateNetwork(): Promise<boolean> {
  return probe(['-rn']);
}

/** Linux only: can this user create a PID namespace, so a check cannot read landbump's environment from /proc? */
export function canIsolateProcesses(): Promise<boolean> {
  return probe(['-r', '--pid', '--fork', '--mount-proc']);
}

const quote = (command: string) => `'${command.replace(/'/g, `'\\''`)}'`;

export function withoutNetwork(command: string): string {
  return `unshare -rn sh -c ${quote(command)}`;
}

/**
 * The one place a person-written command runs (a check, an install, a codemod).
 * Wrapped in the namespaces this machine allows: a fresh PID namespace (landbump's
 * API key and GitHub token are in its own environment, readable at
 * /proc/<parent>/environ by any process of the same user), and no network unless
 * `network` is true.
 */
export async function runSandboxed(command: string, opts: { cwd: string; network: boolean; requireNoNetwork?: boolean; timeoutMs: number }) {
  const flags = ['-r'];
  if (await canIsolateProcesses()) flags.push('--pid', '--fork', '--mount-proc');
  const cutNetwork = !opts.network && (await canIsolateNetwork());
  if (opts.requireNoNetwork && !cutNetwork) throw new Error('isolateNetwork is "on" but this machine cannot create a network namespace (unshare -rn).');
  if (cutNetwork) flags.push('-n');
  const wrapped = flags.length > 1 ? `unshare ${flags.join(' ')} sh -c ${quote(command)}` : command;
  const r = await execShell(wrapped, { cwd: opts.cwd, env: checkEnv(), timeoutMs: opts.timeoutMs });
  return { ...r, isolatedNetwork: cutNetwork };
}
