import type { BreakingChange } from './agent/extract.js';
import type { PlanStep } from './agent/plan.js';
import type { CheckName } from './config.js';
import type { GuardReport } from './guard/test-guard.js';
import type { Source } from './collect/index.js';
import type { LogEvent } from './log.js';

export interface StepRecord {
  bc: string;
  title: string;
  status: 'done' | 'failed' | 'not-affected';
  summary: string;
  files: string[];
  commit?: string;
  typeErrorsAfter?: number;
  codemods?: string[];
}

export interface CheckLine {
  name: CheckName;
  before: 'pass' | 'fail' | 'none';
  after: 'pass' | 'fail' | 'none';
  passedBefore?: number;
  passedAfter?: number;
}

export interface RunResult {
  id: string;
  version: string;
  pkg: string;
  from: string;
  to: string;
  mode: 'upgrade' | 'takeover' | 'next';
  repo: string;
  branch: string;
  base: string;
  model: string;
  budget?: { maxCostUsd: number; maxTurns: number; maxCheckRuns: number; timeoutMinutes: number };
  green: boolean;
  stoppedBy?: string;
  breakingChanges: BreakingChange[];
  plan: PlanStep[];
  steps: StepRecord[];
  fixes: { summary: string; commit?: string }[];
  checks: CheckLine[];
  preExistingFailures: CheckName[];
  guard?: GuardReport;
  typeErrorTrend: number[];
  sources: Pick<Source, 'title' | 'url' | 'kind'>[];
  missingGuides: string[];
  costUsd: number;
  turns: number;
  checkRuns: number;
  ms: number;
  prUrl?: string;
  draft: boolean;
  advisory?: { ghsa: string; url: string; severity: string; summary: string };
  events: LogEvent[];
}
