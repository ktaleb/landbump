// One spending ledger for every real run made while building the benchmark and the
// demo, kept outside the repository. Each run's budget is what is left under the
// total cap, less a margin for the last model turn (the meter checks before a turn,
// so one turn can land past it). A run is refused when too little is left.
import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const LEDGER = process.env.LANDBUMP_SPEND_LEDGER ?? join(homedir(), '.landbump-spend.jsonl');
export const TOTAL_CAP = Number(process.env.LANDBUMP_TOTAL_CAP ?? 20);
const MARGIN = 0.75;
const PER_RUN = 5;

export function spent(): number {
  if (!existsSync(LEDGER)) return 0;
  return readFileSync(LEDGER, 'utf8').split('\n').filter(Boolean).reduce((s, l) => s + (JSON.parse(l).costUsd ?? 0), 0);
}

/** The budget for the next run, or null when the cap does not leave room for one. */
export function nextRunBudget(): number | null {
  const room = TOTAL_CAP - spent() - MARGIN;
  if (room < 1) return null;
  return Math.min(PER_RUN, Math.floor(room * 100) / 100);
}

export function record(what: string, costUsd: number) {
  appendFileSync(LEDGER, JSON.stringify({ at: new Date().toISOString(), what, costUsd }) + '\n');
}
