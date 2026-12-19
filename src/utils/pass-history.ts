// One graph curve, owned by an identity. Everything that decides which points
// belong to a pass (device, temperature sensor, running entity, pass generation
// or anchor start) goes into the identity string: a new identity starts a new
// curve and invalidates replies still in flight, while the same identity keeps
// the points. No element state lives here, so it is testable without the card.
import { mergeHistory, thinTo, type TempSample } from "../graph-phase";

/** Fetch states: not fetched, in progress, done. */
type FetchState = "idle" | "pending" | "done";

export class PassHistory {
  private _identity?: string;
  private _from?: number;
  private _points: TempSample[] = [];
  private _fetch: FetchState = "idle";
  private _fetchedFrom?: number;
  // One number per fetch: a reply from an older fetch (after a reset, a new
  // identity or an earlier from) must not touch the state of a newer one.
  private _seq = 0;

  constructor(private readonly maxPoints = 600) {}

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
   * points belong here; `from` is the earliest time the curve wants.
   * A new identity clears the points, invalidates in-flight replies and sets
   * the fetch state to not fetched. The same identity does nothing, except
   * that an earlier `from` than the fetched one asks for a new fetch.
   */
  open(identity: string, from: number): void {
    if (identity !== this._identity) {
      this._identity = identity;
      this._seq++;
      this._from = from;
      this._points = [];
      this._fetch = "idle";
      this._fetchedFrom = undefined;
      return;
    }
    this._from = from;
    if (this._fetchedFrom !== undefined && from < this._fetchedFrom) {
      // The window grew backwards; the old backfill does not cover it.
      this._fetch = "idle";
      this._fetchedFrom = undefined;
      this._seq++;
    }
  }

  /** Add a live measurement point, thinned at the cap. */
  add(t: number, temp: number): void {
    this._points.push({ t, temp });
    if (this._points.length > this.maxPoints) {
      this._points = thinTo(this._points, this.maxPoints);
    }
  }

  /**
   * Backfill [from, now] once per identity when nothing is fetched yet. A reply
   * is merged only while the identity still holds, whether or not the caller
   * shows the curve right now. An error or empty reply is not retried on every
   * update: only a new identity or an earlier `from` tries again.
   */
  backfill(
    fetch: (from: number, to: number) => Promise<TempSample[]>,
    now: number,
  ): Promise<void> | undefined {
    if (this._fetch !== "idle" || this._from === undefined) return undefined;
    const from = this._from;
    const seq = ++this._seq;
    this._fetch = "pending";
    this._fetchedFrom = from;
    return fetch(from, now)
      .then((remote) => {
        if (seq !== this._seq) return;
        this._fetch = "done";
        if (remote.length) {
          this._points = thinTo(
            mergeHistory(this._points, remote),
            this.maxPoints,
          );
        }
      })
      .catch(() => {
        if (seq === this._seq) this._fetch = "done";
      });
  }

  /** Forget everything (the element was disconnected or re-pointed). */
  reset(): void {
    this._seq++;
    this._identity = undefined;
    this._from = undefined;
    this._points = [];
    this._fetch = "idle";
    this._fetchedFrom = undefined;
  }
}
