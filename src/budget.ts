import type { Budget } from './config.js';

/** USD per million tokens. Priced by the model that actually answered (a fallback can differ). */
const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};
const FALLBACK_PRICE = { input: 8, output: 40, cacheRead: 0.8, cacheWrite: 10 }; // unknown model: price high, never low

export interface Usage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

export function costOf(model: string, u: Usage): number {
  const key = Object.keys(PRICES).find((k) => model === k || model.startsWith(k + '-'));
  const p = key ? PRICES[key]! : FALLBACK_PRICE;
  return (
    ((u.input_tokens ?? 0) * p.input +
      (u.output_tokens ?? 0) * p.output +
      (u.cache_read_input_tokens ?? 0) * p.cacheRead +
      (u.cache_creation_input_tokens ?? 0) * p.cacheWrite) /
    1_000_000
  );
}

export class BudgetExceeded extends Error {
  constructor(readonly what: 'cost' | 'turns' | 'checks' | 'time', message: string) {
    super(message);
  }
}

/**
 * I-4: the run stops when any limit is reached. A stopped run still writes its PR
 * (as a draft) so the work done so far is not thrown away.
 */
export class BudgetMeter {
  costUsd = 0;
  turns = 0;
  checkRuns = 0;
  inputTokens = 0;
  outputTokens = 0;
  readonly startedAt = Date.now();
  constructor(readonly limits: Budget) {
    // A limit that is not a positive number ("$5", null, NaN) would compare false forever and switch the limit off.
    for (const [k, v] of Object.entries(limits)) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`Budget ${k} must be a positive number, not ${JSON.stringify(v)}.`);
    }
  }

  addTurn(model: string, usage: Usage) {
    this.turns += 1;
    this.costUsd += costOf(model, usage);
    this.inputTokens += (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
    this.outputTokens += usage.output_tokens ?? 0;
  }

  addCheckRun() {
    this.checkRuns += 1;
  }

  elapsedMs() {
    return Date.now() - this.startedAt;
  }

  /** Throws when a limit has been reached. Called before every model turn and check run. */
  assert(kind: 'turn' | 'check' = 'turn') {
    const l = this.limits;
    if (this.costUsd >= l.maxCostUsd) throw new BudgetExceeded('cost', `Cost limit reached ($${this.costUsd.toFixed(2)} of $${l.maxCostUsd.toFixed(2)}).`);
    if (kind === 'turn' && this.turns >= l.maxTurns) throw new BudgetExceeded('turns', `Turn limit reached (${this.turns} of ${l.maxTurns}).`);
    if (kind === 'check' && this.checkRuns >= l.maxCheckRuns) throw new BudgetExceeded('checks', `Check-run limit reached (${this.checkRuns} of ${l.maxCheckRuns}).`);
    if (this.elapsedMs() >= l.timeoutMinutes * 60_000) throw new BudgetExceeded('time', `Time limit reached (${l.timeoutMinutes} min).`);
  }

  /**
   * The most output tokens the next turn may produce and stay inside the cost limit,
   * so one long turn cannot carry the run far past it. Input is already counted
   * when the turn is sent, so the overshoot is at most one turn's input.
   */
  maxOutputTokens(model: string, wanted: number): number {
    const left = Math.max(0, this.limits.maxCostUsd - this.costUsd);
    const perToken = costOf(model, { output_tokens: 1 });
    return Math.max(1024, Math.min(wanted, Math.floor(left / perToken + 1e-6)));
  }

  /** Tokens the model may still spend, for the API's task_budget (min 20000). */
  remainingTaskTokens(): number {
    const left = Math.max(0, this.limits.maxCostUsd - this.costUsd);
    // At Opus 5.5 output price, $1 buys 50k output tokens. Floor at the API minimum.
    return Math.max(20_000, Math.floor(left * 50_000));
  }
}
