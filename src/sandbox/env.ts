import { execFile } from '../util.js';

/**
 * I-5: a check never sees your secrets. We build the child environment from an
 * allowlist instead of deleting known secrets, so a secret we never heard of is
 * still left out.
 */
const ALLOWED = new Set([
  'PATH', 'Path', 'PATHEXT', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  'TEMP', 'TMP', 'TMPDIR', 'SystemRoot', 'SYSTEMROOT', 'SystemDrive', 'windir', 'ComSpec', 'COMSPEC',
  'OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData',
  'CommonProgramFiles', 'LANG', 'LC_ALL', 'TERM', 'SHELL', 'USER', 'LOGNAME', 'CI', 'TZ',
  'NODE_OPTIONS', 'NODE_ENV', 'FORCE_COLOR', 'NO_COLOR', 'COREPACK_HOME', 'NVM_DIR', 'VOLTA_HOME', 'PNPM_HOME',
  'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'npm_config_cache', 'npm_config_registry', 'npm_config_userconfig',
]);

const SECRET_SHAPE = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION|PRIVATE)/i;

export function checkEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(source)) {
    if (v === undefined) continue;
    if (!ALLOWED.has(k)) continue;
    if (SECRET_SHAPE.test(k)) continue;
    env[k] = v;
  }
  env.CI = env.CI ?? 'true';
  env.FORCE_COLOR = '0';
  env.NO_COLOR = '1';
  return env;
}

let unshareWorks: boolean | undefined;

/** Linux only: can this user create a network namespace with nothing in it? */
export async function canIsolateNetwork(): Promise<boolean> {
  if (process.platform !== 'linux') return false;
  if (unshareWorks !== undefined) return unshareWorks;
  const r = await execFile('unshare', ['-rn', 'true'], { cwd: process.cwd(), timeoutMs: 5000 });
  unshareWorks = r.code === 0;
  return unshareWorks;
}

/** Wrap a person-written command so it runs with no network. Quoting is the shell's single-quote rule. */
export function withoutNetwork(command: string): string {
  return `unshare -rn sh -c '${command.replace(/'/g, `'\\''`)}'`;
}
