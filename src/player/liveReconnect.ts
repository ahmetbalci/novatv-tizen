import type { LoadOptions } from './types';

const MAX_ATTEMPTS = 8;
// A channel that never played is probably dead, so show the error sooner
const MAX_ATTEMPTS_BEFORE_FIRST_PLAY = 3;
const MAX_DELAY_MS = 10000;
const STABLE_MS = 10000;

/** Reconnect timing for live streams, shared by both engines. Does nothing for VOD. */
export class LiveReconnect {
  private open: (url: string, options: LoadOptions) => void;
  private options: LoadOptions | null = null;
  private onFallback = false;
  private attempts = 0;
  private hasPlayed = false;
  private playingSince: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private suspended = false;
  /** A reconnect is due but has not started yet */
  pending = false;

  constructor(open: (url: string, options: LoadOptions) => void) {
    this.open = open;
  }

  /** Starts from zero for a newly loaded stream */
  reset(options: LoadOptions): void {
    this.cancel();
    this.options = options.isLive ? options : null;
    this.onFallback = false;
    this.attempts = 0;
    this.hasPlayed = false;
    this.playingSince = null;
  }

  playing(): void {
    this.hasPlayed = true;
    this.playingSince ??= performance.now();
  }

  interrupted(): void {
    if (this.playingSince !== null && performance.now() - this.playingSince >= STABLE_MS) {
      this.attempts = 0;
    }
    this.playingSince = null;
  }

  /** Returns false when the stream is not live or all attempts are used up */
  schedule(): boolean {
    if (!this.options) return false;
    if (this.pending) return true;
    this.interrupted();
    const limit = this.hasPlayed ? MAX_ATTEMPTS : MAX_ATTEMPTS_BEFORE_FIRST_PLAY;
    if (this.attempts >= limit) return false;
    const delay = Math.min(1000 * 2 ** this.attempts, MAX_DELAY_MS);
    this.attempts++;
    this.pending = true;
    if (!this.suspended) this.timer = setTimeout(() => this.run(), delay);
    return true;
  }

  suspend(): void {
    this.suspended = true;
    this.interrupted();
    this.clearTimer();
  }

  /** Returns true if a pending reconnect was started */
  restore(): boolean {
    this.suspended = false;
    if (!this.pending) return false;
    this.run();
    return true;
  }

  cancel(): void {
    this.clearTimer();
    this.pending = false;
    this.options = null;
  }

  private run(): void {
    this.clearTimer();
    this.pending = false;
    if (!this.options) return;
    const { url, fallbackUrl } = this.options;
    this.onFallback = !this.onFallback && !!fallbackUrl;
    this.open(this.onFallback ? fallbackUrl! : url, this.options);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
