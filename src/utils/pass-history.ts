// One graph curve, owned by an identity. Everything that decides which points
// belong to a pass (device, temperature sensor, running entity, pass generation
// or anchor start) goes into the identity string: a new identity starts a new
// curve and invalidates replies still in flight, while the same identity keeps
// the points. The sampling rule (record on change, minimum gap, trailing
// window) lives here too, so the card has one owner per curve. No element
// state lives here, so it is testable without the card.
import { mergeHistory, thinTo, type TempSample } from "../graph-phase";
import { FetchGate } from "./fetch-gate";

/** How long after a failed backfill the curve asks again: the tracker's own
 * revalidation pace. */
const RETRY_MS = 5 * 60_000;

/** Fetch states: not fetched, in progress, done. */
type FetchState = "idle" | "pending" | "done";

export interface PassHistoryOptions {
  /** Cap on points (default 600). Over it the curve is thinned, never cut. */
  maxPoints?: number;
  /** Record on every temperature change, not only at the time gap. */
  onChange?: boolean;
  /** Minimum time between time-gated points. */
  minGapMs?: number;
  /** Trailing window: points older than this are dropped. */
  windowMs?: number;
}

export class PassHistory {
  private _identity?: string;
  private _from?: number;
  private _points: TempSample[] = [];
  private _fetch: FetchState = "idle";
  private _fetchedFrom?: number;
  // One number per fetch: a reply from an older fetch (after a reset, a new
  // identity or an earlier from) must not touch the state of a newer one.
  private _seq = 0;
  /** When the next backfill attempt may start, counted from the last answer. */
  private _gate = new FetchGate(RETRY_MS);
  private readonly _maxPoints: number;
  private readonly _onChange: boolean;
  private readonly _minGapMs: number;
  private readonly _windowMs?: number;

  constructor(opts: PassHistoryOptions = {}) {
    this._maxPoints = opts.maxPoints ?? 600;
    this._onChange = opts.onChange ?? false;
    this._minGapMs = opts.minGapMs ?? 0;
    this._windowMs = opts.windowMs;
  }

  /** The curve's points, oldest first. */
  get points(): readonly TempSample[] {
    return this._points;
  }

  /** Fetch state, for tests and debugging. */
  get fetchState(): FetchState {
    return this._fetch;
  }

  /**
   * Point the curve at a pass. `identity` covers everything that decides which
   * points belong here; `from` is the earliest time the curve wants, if known.
   * A new identity clears the points, invalidates in-flight replies and sets
   * the fetch state to not fetched. The same identity does nothing, except
   * that an earlier `from` than the fetched one asks for a new fetch.
   */
  open(identity: string, from?: number): void {
    if (identity !== this._identity) {
      this._identity = identity;
      this._seq++;
      this._gate.reset();
      this._from = from;
      this._points = [];
      this._fetch = "idle";
      this._fetchedFrom = undefined;
      return;
    }
    this._from = from;
    if (
      from !== undefined &&
      this._fetchedFrom !== undefined &&
      from < this._fetchedFrom
    ) {
      // The window grew backwards; the old backfill does not cover it.
      this._fetch = "idle";
      this._fetchedFrom = undefined;
      this._seq++;
      this._gate.reset();
    }
  }

  /** Add a live measurement point under the sampling rule. */
  add(t: number, temp: number): void {
    const last = this._points[this._points.length - 1];
    if (
      !last ||
      (this._onChange && last.temp !== temp) ||
      t - last.t >= this._minGapMs
    ) {
      this._points.push({ t, temp });
    }
    if (this._windowMs !== undefined) {
      const cutoff = t - this._windowMs;
      while (this._points.length && this._points[0].t < cutoff) {
        this._points.shift();
      }
    }
    if (this._points.length > this._maxPoints) {
      this._points = thinTo(this._points, this._maxPoints);
    }
  }

  /**
   * Backfill [from, now] once per identity when nothing is fetched yet. A reply
   * is merged only while the identity still holds, whether or not the caller
   * shows the curve right now. An empty answer is final for the curve (the
   * card's own samples keep filling it in), while a failed one is retried
   * after the gate's interval, never on every update.
   */
  backfill(
    fetch: (from: number, to: number) => Promise<TempSample[]>,
    now: number,
  ): Promise<void> | undefined {
    if (this._fetch !== "idle" || this._from === undefined) return undefined;
    if (!this._gate.mayAsk(now)) return undefined;
    this._gate.asked();
    const from = this._from;
    const seq = ++this._seq;
    this._fetch = "pending";
    this._fetchedFrom = from;
    return fetch(from, now)
      .then((remote) => {
        if (seq !== this._seq) return;
        this._gate.settled(Date.now());
        this._fetch = "done";
        if (remote.length) {
          this._points = thinTo(
            mergeHistory(this._points, remote),
            this._maxPoints,
          );
        }
      })
      .catch(() => {
        if (seq !== this._seq) return;
        this._gate.settled(Date.now());
        // An error is not an answer: ask again after the interval.
        this._fetch = "idle";
        this._fetchedFrom = undefined;
      });
  }

  /** Forget everything (the element was disconnected or re-pointed). */
  reset(): void {
    this._seq++;
    this._gate.reset();
    this._identity = undefined;
    this._from = undefined;
    this._points = [];
    this._fetch = "idle";
    this._fetchedFrom = undefined;
  }
}
