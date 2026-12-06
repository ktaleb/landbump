import type Anthropic from '@anthropic-ai/sdk';
import { turn, textOf, type Msg, type ModelOptions, type Tool } from './model.js';
import { runTool, type ToolContext } from '../tools/index.js';

type ToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam;

export type StepOutcome = { done: true; summary: string } | { done: false; reason: string };

/**
 * One conversation for the whole run, so later steps see what earlier steps did
 * and the prefix stays cached. The orchestrator hands it one step at a time; the
 * step ends when the model calls step_done or cannot_do.
 */
export class EditSession {
  private messages: Msg[] = [];
  private pending: ToolResult[] = [];

  constructor(
    private readonly ctx: ToolContext,
    private readonly opts: ModelOptions,
    private readonly system: string,
    private readonly tools: Tool[],
  ) {}

  async runStep(instruction: string, maxTurns = 30): Promise<StepOutcome> {
    this.say(instruction);
    for (let i = 0; i < maxTurns; i++) {
      const reply = await turn(this.opts, { system: this.system, messages: this.messages, tools: this.tools, maxTokens: 64_000 });
      // Appended unchanged: thinking blocks stay valid only in the conversation that produced them.
      this.messages.push({ role: 'assistant', content: reply.content as unknown as Anthropic.Beta.Messages.BetaContentBlockParam[] });

      const calls = reply.content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === 'tool_use');
      if (reply.stop_reason === 'max_tokens' && calls.length === 0) {
        this.say('Your last answer was cut off at the output limit. Continue, making smaller edits per tool call.');
        continue;
      }
      if (calls.length === 0) {
        const said = textOf(reply);
        if (said) this.ctx.log.dim(`    ${said.split('\n')[0]!.slice(0, 120)}`);
        this.say('Call step_done when this step is finished, or cannot_do if it cannot be finished safely.');
        continue;
      }

      let outcome: StepOutcome | undefined;
      for (const call of calls) {
        const truncated = reply.stop_reason === 'max_tokens' && call === calls.at(-1);
        if (truncated) {
          this.pending.push({ type: 'tool_result', tool_use_id: call.id, content: 'INVALID_JSON: this call was cut off at the output limit and was not run. Send it again, smaller.', is_error: true });
          continue;
        }
        const r = await runTool(this.ctx, call.name, call.input);
        if (r.kind === 'step_done') {
          outcome = { done: true, summary: r.summary };
          this.pending.push({ type: 'tool_result', tool_use_id: call.id, content: 'Recorded.' });
        } else if (r.kind === 'cannot_do') {
          outcome = { done: false, reason: r.reason };
          this.pending.push({ type: 'tool_result', tool_use_id: call.id, content: 'Recorded.' });
        } else {
          this.pending.push({ type: 'tool_result', tool_use_id: call.id, content: r.content, ...(r.isError ? { is_error: true } : {}) });
        }
      }
      if (outcome) return outcome;
      this.flush();
    }
    return { done: false, reason: `Step not finished within ${maxTurns} model turns.` };
  }

  /** Tool results always lead the next user message, in the order the calls were made. */
  private say(text: string) {
    const content: Anthropic.Beta.Messages.BetaContentBlockParam[] = [...this.pending, { type: 'text', text }];
    this.pending = [];
    this.messages.push({ role: 'user', content });
  }

  private flush() {
    if (!this.pending.length) return;
    this.messages.push({ role: 'user', content: this.pending });
    this.pending = [];
  }
}
