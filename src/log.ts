/**
 * Terminal output, in the same shape as the README's Fig. 1, plus a structured
 * event log written to .landbump/runs/<id>.json (the benchmark and the demo GIF
 * are built from it, so neither is ever staged).
 */
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code: string) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
export const color = {
  dim: c('2'),
  bold: c('1'),
  green: c('32'),
  red: c('31'),
  blue: c('34'),
  yellow: c('33'),
};

export type EventKind = 'cmd' | 'head' | 'ok' | 'bad' | 'plan' | 'step' | 'dim' | 'land' | 'warn';

export interface LogEvent {
  t: number; // ms since run start
  kind: EventKind;
  text: string;
}

export class RunLog {
  readonly started = Date.now();
  readonly events: LogEvent[] = [];
  constructor(private readonly quiet = false) {}

  private emit(kind: EventKind, text: string) {
    this.events.push({ t: Date.now() - this.started, kind, text });
    if (this.quiet) return;
    const painted =
      kind === 'ok' || kind === 'land'
        ? color.green(text)
        : kind === 'bad'
          ? color.red(text)
          : kind === 'head'
            ? color.bold(color.blue(text))
            : kind === 'dim'
              ? color.dim(text)
              : kind === 'warn'
                ? color.yellow(text)
                : text;
    process.stdout.write(painted + '\n');
  }

  cmd(text: string) { this.emit('cmd', text); }
  head(text: string) { this.emit('head', text); }
  ok(text: string) { this.emit('ok', `✓ ${text}`); }
  bad(text: string) { this.emit('bad', `✗ ${text}`); }
  warn(text: string) { this.emit('warn', `! ${text}`); }
  plan(text: string) { this.emit('plan', text); }
  step(text: string) { this.emit('step', text); }
  dim(text: string) { this.emit('dim', text); }
  land(text: string) { this.emit('land', `✓ ${text}`); }
  blank() { this.emit('dim', ''); }
}

/** "▸ 2/4 BC-2 ............ ✓ typecheck" */
export function dotted(left: string, right: string, width = 52): string {
  const dots = Math.max(3, width - left.length);
  return `${left} ${'.'.repeat(dots)} ${right}`;
}
