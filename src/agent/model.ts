import Anthropic from '@anthropic-ai/sdk';
import type { BudgetMeter } from '../budget.js';

export type Msg = Anthropic.Beta.Messages.BetaMessageParam;
export type Tool = Anthropic.Beta.Messages.BetaTool;
export type Reply = Anthropic.Beta.Messages.BetaMessage;

const BETAS = ['server-side-fallback-2026-07-01', 'task-budgets-2026-03-13'];

export class ModelStopped extends Error {
  constructor(readonly reason: string, message: string) {
    super(message);
  }
}

export interface ModelOptions {
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  meter: BudgetMeter;
}

let client: Anthropic | undefined;
export function anthropic(): Anthropic {
  if (!client) {
    if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN && !process.env.ANTHROPIC_PROFILE) {
      // The zero-argument client also reads an `ant auth login` profile; let it try and fail with its own message.
    }
    client = new Anthropic({ maxRetries: 4 });
  }
  return client;
}

let fallbacksSupported = true;

/** One model turn: streamed (large outputs), adaptive thinking, the run's effort, cost metered. */
export async function turn(
  opts: ModelOptions,
  req: { system: string; messages: Msg[]; tools?: Tool[]; schema?: Record<string, unknown>; maxTokens?: number },
): Promise<Reply> {
  opts.meter.assert('turn');
  const body: Anthropic.Beta.Messages.MessageCreateParamsStreaming = {
    model: opts.model,
    max_tokens: opts.meter.maxOutputTokens(opts.model, req.maxTokens ?? 32_000),
    system: req.system,
    messages: req.messages,
    thinking: { type: 'adaptive' },
    cache_control: { type: 'ephemeral' },
    output_config: {
      effort: opts.effort,
      task_budget: { type: 'tokens', total: opts.meter.remainingTaskTokens() },
      ...(req.schema ? { format: { type: 'json_schema', schema: req.schema } } : {}),
    },
    ...(req.tools ? { tools: req.tools } : {}),
    ...(fallbacksSupported ? { fallbacks: 'default' as const } : {}),
    betas: BETAS,
    stream: true,
  };
  let reply: Reply;
  try {
    reply = await anthropic().beta.messages.stream(body).finalMessage();
  } catch (err) {
    if (fallbacksSupported && err instanceof Anthropic.BadRequestError && /fallback/i.test(err.message)) {
      fallbacksSupported = false;
      return turn(opts, req);
    }
    throw err;
  }
  opts.meter.addTurn(reply.model ?? opts.model, reply.usage);
  if (reply.stop_reason === 'refusal') throw new ModelStopped('refusal', 'The model declined to continue this upgrade.');
  return reply;
}

/** A structured-output call: the answer is JSON matching `schema`, parsed and returned. */
export async function structured<T>(opts: ModelOptions, system: string, user: string, schema: Record<string, unknown>, maxTokens = 32_000): Promise<T> {
  const reply = await turn(opts, { system, messages: [{ role: 'user', content: user }], schema, maxTokens });
  if (reply.stop_reason === 'max_tokens') throw new ModelStopped('max_tokens', 'The answer was cut off at the token limit.');
  const text = reply.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('');
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ModelStopped('bad_json', 'The model returned output that is not valid JSON.');
  }
}

export function textOf(reply: Reply): string {
  return reply.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n').trim();
}
