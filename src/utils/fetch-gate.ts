// One gate per fetch: may it ask now, and when did the last answer arrive?
// A single timestamp governs the next attempt whatever the outcome (a value,
// an empty answer or an error), so a reply can never turn into a per-update
// retry loop, and an empty answer is never mistaken for a final one by
// accident. Averages, last-session and the graph history share it.

/** How long an answer is trusted before the fetch may ask again. */
export class FetchGate {
  private _pending = false;
  private _settledAt?: number;

  constructor(private readonly intervalMs: number) {}

  /** Whether a request is out right now. */
  get pending(): boolean {
    return this._pending;
  }

  /** Whether a new request may start at `now`. */
  mayAsk(now: number): boolean {
    if (this._pending) return false;
    return (
      this._settledAt === undefined || now - this._settledAt >= this.intervalMs
    );
  }

  /** A request is on its way. */
  asked(): void {
    this._pending = true;
  }

  /** The answer arrived (value, empty or error alike), at `now`. */
  settled(now: number): void {
    this._pending = false;
    this._settledAt = now;
  }

  /** Forget everything (a new identity starts afresh). */
  reset(): void {
    this._pending = false;
    this._settledAt = undefined;
  }
}
