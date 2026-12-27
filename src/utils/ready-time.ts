// The ready-time rule and the session-start lookup, shared by the card and the
// badge so both show the same estimate. SaunaState is always °C.
import type { Hass } from "../types";
import { onClusterSummary, SESSION_GAP_MS } from "../graph-phase";
import { fetchStateHistory } from "./history";
import { FetchGate } from "./fetch-gate";

/** How far back the session-start lookup reads. */
const LOOKBACK_MS = 24 * 3600_000;
/** How long an unusable start answer is trusted before asking again. */
const START_RETRY_MS = 5 * 60_000;

/**
 * Estimated ready time (epoch ms). Early in a session the trend ETA is
 * unusable (measured mean error 278 min at minute 10, 112 at 15, 24 at 20), so
 * during the first quarter of the heater's warm-up estimate `start +
 * heat_up_time` is used; afterwards the ETA wins (6-10 min mean error from
 * minute 30). Without heat_up_time the first 20 minutes get no forecast.
 * Without a start the ETA is returned as-is (the fallback the text has always
 * used).
 */
export function forecastReadyAt(opts: {
  now: number;
  start?: number;
  heatUpMin?: number;
  etaMin?: number;
  /** The integration's clock time, used only when there is no minute estimate
   * and it is a valid time in the future. */
  readyAtMs?: number;
  /** The integration's learned minutes-to-target estimate. Only passed while
   * the sauna is heating. When present it wins outright: it counts down from
   * the first minute, so neither the quarter rule nor a zero needs special
   * handling (zero means now, never a future clock time). */
  learnedMin?: number;
}): number | undefined {
  const { now, start, heatUpMin } = opts;
  if (opts.learnedMin !== undefined && opts.learnedMin >= 0) {
    return now + opts.learnedMin * 60000;
  }
  const etaMin =
    opts.etaMin ??
    (opts.readyAtMs !== undefined && opts.readyAtMs > now
      ? (opts.readyAtMs - now) / 60000
      : undefined);
  const hasHeatUp = heatUpMin !== undefined && heatUpMin > 0;
  const earlyMs = hasHeatUp ? (heatUpMin / 4) * 60000 : 20 * 60000;
  if (start !== undefined && now - start < earlyMs) {
    return hasHeatUp ? start + heatUpMin * 60000 : undefined;
  }
  return etaMin === undefined ? undefined : now + etaMin * 60000;
}

/**
 * One element's session start. The tracker owns the session boundaries: fed
 * the derived on/off of the running entity once per update, it decides when a
 * session begins and ends. A short off period (a thermostat pause, shorter
 * than SESSION_GAP_MS) keeps the session; a longer one ends it, so the next
 * session looks its start up afresh. An unavailable or unknown state never
 * ends a session. The start itself is observed live on an on edge or recovered
 * from the running entity's history (heat_on, then switch/climate), so a
 * reload or an app/panel start still anchors the graph and the estimate.
 * One instance per element; `track` keeps it pointed at what the element
 * shows and drops a late reply for anything else.
 */
export class SessionStartTracker {
  private _start?: number;
  private _key?: string;
  private _entityId?: string;
  private _fetchedKey?: string;
  /** The key whose start answer was unusable (an error, or an empty answer
   * while the pass may still be running) and may be asked again. */
  private _retryKey?: string;
  /** When the next lookup may start, counted from the last answer. */
  private _gate = new FetchGate(START_RETRY_MS);
  private _offSince?: number;
  // The element saw a running session turn off, and when (dated like _offSince).
  // Unlike _offSince it is not set by a first sighting that is already off.
  private _seenOffAt?: number;
  // An off row has been seen for this entity, so an on edge can be a start.
  private _offSinceSeen = false;
  // The element has seen the current session running. A later on edge is then
  // a resume (a thermostat pause), not a new start.
  private _sessionSeen = false;
  // The pass has already been ended by the off gap: it ends once, not on every
  // update of a long off (which would clear the lookup state each time).
  private _passEnded = false;
  // Bumped whenever the session ends or the element is re-pointed: a reply
  // from an older generation is dropped even though the key still matches.
  private _generation = 0;
  // When the element last saw the copy on, and off. A timestamp older than
  // the last sighting of the opposite state cannot be this edge's time.
  private _lastOnSeenAt?: number;
  private _lastOffSeenAt?: number;

  /** `onChange` re-renders the element: called when a start is found or a
   * lookup settles, so a shown estimate never waits for the next hass update. */
  constructor(private readonly onChange: () => void) {}

  /** The known session start (epoch ms). */
  get start(): number | undefined {
    return this._start;
  }

  /** Bumped when the pass (or the pointed-at device) changes; buffers tied to
   * the pass can key on it instead of on phase edges. */
  get generation(): number {
    return this._generation;
  }

  /** When the sauna turned off, dated by the rule in track, for a window that
   * opens when it stops. Undefined while it runs. */
  get offAt(): number | undefined {
    return this._offSince;
  }

  /** When the element itself saw a running sauna turn off, for the pass that
   * just ended; undefined while it runs, or when it only ever saw it off. */
  get seenOffAt(): number | undefined {
    return this._seenOffAt;
  }

  /** Forget the start and the lookup (the element was re-pointed or removed). */
  reset(): void {
    this._seenOffAt = undefined;
    this._passEnded = false;
    this._key = undefined;
    this._entityId = undefined;
    this._offSince = undefined;
    this._offSinceSeen = false;
    this._sessionSeen = false;
    this._lastOnSeenAt = undefined;
    this._lastOffSeenAt = undefined;
    this._newGeneration();
  }

  /**
   * Feed the running entity's derived on/off once per update. `deviceId` and
   * `entityId` identify what is shown; a change drops the previous session.
   * `on` is `powerOn` from SaunaState: true running, false off, undefined
   * unknown (which never ends a session). `changedAt` is the entity's own last
   * change, so an edge the tab saw late (it slept or lost the connection) is
   * still dated when it happened; without it the sighting time is used.
   */
  track(
    deviceId: string | undefined,
    entityId: string | undefined,
    on: boolean | undefined,
    now: number,
    changedAt?: number,
  ): void {
    const key = `${deviceId ?? ""}|${entityId ?? ""}`;
    if (key !== this._key) {
      // The first sighting only adopts the key; a later change drops the pass.
      const known = this._key !== undefined;
      this._key = key;
      this._entityId = entityId;
      this._offSince = undefined;
      this._seenOffAt = undefined;
      this._offSinceSeen = false;
      this._sessionSeen = false;
      this._lastOnSeenAt = undefined;
      this._lastOffSeenAt = undefined;
      if (known) this._newGeneration();
    }
    if (on === undefined) return; // unavailable/unknown never ends a session
    // The timestamp is only a proposal: one older than the last sighting of
    // the opposite state cannot be this edge's time (the card saw that state
    // later), so the sighting time is used, exactly as when it is missing.
    const seenAt = on ? this._lastOffSeenAt : this._lastOnSeenAt;
    const at =
      changedAt !== undefined &&
      Number.isFinite(changedAt) &&
      (seenAt === undefined || changedAt >= seenAt)
        ? Math.min(changedAt, now)
        : now;
    if (on) {
      // An off longer than the session gap ends the previous session.
      if (
        this._offSince !== undefined &&
        !this._passEnded &&
        now - this._offSince > SESSION_GAP_MS
      ) {
        this._sessionSeen = false;
        this._newGeneration();
      }
      this._passEnded = false;
      this._offSince = undefined;
      this._seenOffAt = undefined;
      // A start is only observed when the element watched this session begin:
      // it was off first. A first sighting may be mid-session, and a resume
      // after a short pause must not restart the forecast.
      if (!this._sessionSeen && this._offSinceSeen) this._start = at;
      this._sessionSeen = true;
      this._lastOnSeenAt = now;
    } else {
      if (this._offSince === undefined && this._sessionSeen) {
        this._seenOffAt = at;
      }
      this._offSince ??= at;
      this._offSinceSeen = true;
      this._lastOffSeenAt = now;
      if (now - this._offSince > SESSION_GAP_MS && !this._passEnded) {
        this._passEnded = true;
        this._sessionSeen = false;
        this._newGeneration();
      }
    }
  }

  /** Look the start up from history, once per session. An unusable answer
   * (an error, or an empty history while the pass may still be running) is
   * retried at the gate's pace, never on every update. */
  maybeFetch(hass: Hass | undefined, now: number): void {
    const entityId = this._entityId;
    const key = this._key;
    if (!hass?.callWS || !entityId || !key) return;
    if (this._fetchedKey === key && this._retryKey !== key) return;
    if (!this._gate.mayAsk(now)) return;
    this._fetchedKey = key;
    this._gate.asked();
    const generation = this._generation;
    fetchStateHistory(
      hass,
      entityId,
      new Date(now - LOOKBACK_MS),
      new Date(now),
    )
      .then((rows) => {
        if (this._key !== key || this._generation !== generation) return;
        this._gate.settled(Date.now());
        // Only a history that still describes the ongoing session may be
        // used: one that ends in a long off says nothing about this pass. The
        // same pass classifies the states for both answers.
        const { start, ended } = onClusterSummary(rows, SESSION_GAP_MS, now);
        // Usable only when the pass is still running and a start was found.
        // An empty history, or one that looks ended, is exactly what the
        // lagging recorder gives right after a start (the old rows are there,
        // the new "on" row is not), so anything else is asked again.
        this._retryKey = !ended && start !== undefined ? undefined : key;
        if (!ended && start !== undefined) {
          // A later answer never replaces an earlier (better) one.
          if (this._start === undefined || start < this._start) {
            this._start = start;
          }
        }
        this.onChange();
      })
      .catch(() => {
        if (this._key !== key || this._generation !== generation) return;
        this._gate.settled(Date.now());
        this._retryKey = key;
        this.onChange();
      });
  }

  private _newGeneration(): void {
    this._generation++;
    this._start = undefined;
    this._fetchedKey = undefined;
    this._retryKey = undefined;
    this._gate.reset();
  }
}
