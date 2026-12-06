import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type CheckName = 'install' | 'typecheck' | 'lint' | 'test' | 'build';
export const CHECK_ORDER: CheckName[] = ['install', 'typecheck', 'lint', 'test', 'build'];

export type PackageManager = 'npm' | 'pnpm' | 'yarn';

export interface Budget {
  maxCostUsd: number;
  maxTurns: number;
  maxCheckRuns: number;
  timeoutMinutes: number;
}

export interface Config {
  /** Each named check maps to a command a person wrote. The model can only pick a name. */
  checks: Partial<Record<CheckName, string>>;
  packageManager: PackageManager;
  budget: Budget;
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** Globs that identify test files, for the test guard. */
  testFiles: string[];
  /** Authors whose PRs `landbump takeover` will finish. */
  takeoverAuthors: string[];
  /** Run non-install checks without network where the OS allows it ("auto"), always ("on"), or never ("off"). */
  isolateNetwork: 'auto' | 'on' | 'off';
  /** Extra paths the agent may not edit, on top of the built-in list. */
  protectedPaths: string[];
}

export const DEFAULT_BUDGET: Budget = { maxCostUsd: 5, maxTurns: 60, maxCheckRuns: 60, timeoutMinutes: 30 };

export const DEFAULT_TEST_GLOBS = [
  '**/*.test.{js,jsx,ts,tsx,mjs,cjs,mts,cts}',
  '**/*.spec.{js,jsx,ts,tsx,mjs,cjs,mts,cts}',
  '**/__tests__/**',
  'test/**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}',
  'tests/**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}',
];

export const CONFIG_FILE = 'landbump.config.json';

export function detectPackageManager(root: string): PackageManager {
  if (existsSync(join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(root, 'yarn.lock'))) return 'yarn';
  return 'npm';
}

export function readPackageJson(root: string): Record<string, any> {
  const p = join(root, 'package.json');
  if (!existsSync(p)) throw new Error(`No package.json in ${root}. landbump v1 works on npm/TypeScript projects.`);
  return JSON.parse(readFileSync(p, 'utf8'));
}

/** Checks inferred from package.json scripts, when no config file names them. */
export function detectChecks(root: string, pm: PackageManager): Partial<Record<CheckName, string>> {
  const pkg = readPackageJson(root);
  const scripts: Record<string, string> = pkg.scripts ?? {};
  const runner = pm === 'npm' ? 'npm run' : pm;
  const checks: Partial<Record<CheckName, string>> = {
    install: pm === 'npm' ? 'npm install --no-audit --no-fund' : `${pm} install`,
  };
  if (scripts.typecheck) checks.typecheck = `${runner} typecheck`;
  else if (existsSync(join(root, 'tsconfig.json'))) checks.typecheck = pm === 'npm' ? 'npx tsc --noEmit' : `${pm} exec tsc --noEmit`;
  if (scripts.lint) checks.lint = `${runner} lint`;
  if (scripts.test && !/no test specified/.test(scripts.test)) checks.test = `${runner} test`;
  return checks;
}

export function loadConfig(root: string, overrides: Partial<Config> = {}): Config {
  const file = join(root, CONFIG_FILE);
  const fromFile: Partial<Config> = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const packageManager = fromFile.packageManager ?? detectPackageManager(root);
  const detected = detectChecks(root, packageManager);
  const config: Config = {
    checks: { ...detected, ...(fromFile.checks ?? {}) },
    packageManager,
    budget: { ...DEFAULT_BUDGET, ...(fromFile.budget ?? {}) },
    model: fromFile.model ?? 'claude-opus-5-5',
    effort: fromFile.effort ?? 'high',
    testFiles: fromFile.testFiles ?? DEFAULT_TEST_GLOBS,
    takeoverAuthors: fromFile.takeoverAuthors ?? ['dependabot[bot]', 'renovate[bot]'],
    isolateNetwork: fromFile.isolateNetwork ?? 'auto',
    protectedPaths: fromFile.protectedPaths ?? [],
  };
  return {
    ...config,
    ...overrides,
    budget: { ...config.budget, ...(overrides.budget ?? {}) },
    checks: { ...config.checks, ...(overrides.checks ?? {}) },
  };
}

/** The command that adds or changes one dependency. Built by us from a validated name, never by the model. */
export function addCommand(pm: PackageManager, spec: string, dev: boolean): string {
  if (!/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*@[\w.^~<>=*|-]+$/i.test(spec)) throw new Error(`Refusing odd package spec: ${spec}`);
  if (pm === 'pnpm') return `pnpm add ${dev ? '-D ' : ''}${spec}`;
  if (pm === 'yarn') return `yarn add ${dev ? '-D ' : ''}${spec}`;
  return `npm install --no-audit --no-fund ${dev ? '--save-dev ' : ''}${spec}`;
}

export interface DependencyChange { name: string; version: string; dev: boolean }

/**
 * Write several dependency versions into package.json at once, each in the section it
 * already lives in (a new one goes where `dev` says). Then one plain install settles
 * the lockfile. Packages whose peer ranges tie them together (react, react-dom and
 * their type packages) cannot be moved one install at a time: each single change is
 * refused while the others are still on the old major.
 */
export function writeDependencies(pkgJson: Record<string, any>, changes: DependencyChange[]): Record<string, any> {
  const out = structuredClone(pkgJson);
  for (const c of changes) {
    if (!/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(c.name)) throw new Error(`Refusing odd package name: ${c.name}`);
    if (!/^[\w.^~<>=*| -]+$/.test(c.version) || c.version.length > 60) throw new Error(`Refusing odd version: ${c.version}`);
    const section = out.dependencies?.[c.name] !== undefined ? 'dependencies' : out.devDependencies?.[c.name] !== undefined ? 'devDependencies' : c.dev ? 'devDependencies' : 'dependencies';
    out[section] = { ...out[section], [c.name]: c.version };
  }
  return out;
}

export function removeCommand(pm: PackageManager, name: string): string {
  if (!/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(name)) throw new Error(`Refusing odd package name: ${name}`);
  if (pm === 'pnpm') return `pnpm remove ${name}`;
  if (pm === 'yarn') return `yarn remove ${name}`;
  return `npm uninstall --no-audit --no-fund ${name}`;
}
