// The ready-time rule and the session-start lookup, shared by the card and the
// badge so both show the same estimate. SaunaState is always °C.
import type { Hass } from "../types";
import { lastOnClusterStart, SESSION_GAP_MS } from "../graph-phase";
import { fetchStateHistory } from "./history";

/** How far back the session-start lookup reads. */
const LOOKBACK_MS = 24 * 3600_000;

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
}): number | undefined {
  const { now, start, heatUpMin, etaMin } = opts;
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
  private _resolved = false;
  private _offSince?: number;
  // The element has seen this entity off at least once; only then can an on
  // edge be read as a start (a first sighting may be mid-session).
  private _sawOff = false;

  constructor(private readonly onFound: () => void) {}

  /** The known session start (epoch ms). */
  get start(): number | undefined {
    return this._start;
  }

  /** True once a lookup has answered (with or without a start). */
  get resolved(): boolean {
    return this._resolved;
  }

  /** Forget the start and the lookup (the element was re-pointed or removed). */
  reset(): void {
    this._key = undefined;
    this._entityId = undefined;
    this._offSince = undefined;
    this._clearSession();
  }

  /**
   * Feed the running entity's derived on/off once per update. `deviceId` and
   * `entityId` identify what is shown; a change drops the previous session.
   * `on` is `powerOn` from SaunaState: true running, false off, undefined
   * unknown (which never ends a session).
   */
  track(
    deviceId: string | undefined,
    entityId: string | undefined,
    on: boolean | undefined,
    now: number,
  ): void {
    const key = `${deviceId ?? ""}|${entityId ?? ""}`;
    if (key !== this._key) {
      this._key = key;
      this._entityId = entityId;
      this._offSince = undefined;
      this._sawOff = false;
      this._clearSession();
    }
    if (on === undefined) return;
    if (on) {
      // An on edge after a long off starts a new session; after a short one
      // (a thermostat pause) the same session continues.
      if (
        this._offSince !== undefined &&
        now - this._offSince > SESSION_GAP_MS
      ) {
        this._clearSession();
      }
      // A first sighting may be mid-session, so seed a start only after an
      // observed off; history corrects the rest.
      if (this._sawOff && this._start === undefined) this._start = now;
      this._offSince = undefined;
    } else {
      this._sawOff = true;
      this._offSince ??= now;
      if (now - this._offSince > SESSION_GAP_MS) this._clearSession();
    }
  }

  /** Look the start up from history, once per session. */
  maybeFetch(hass: Hass | undefined, now: number): void {
    const entityId = this._entityId;
    const key = this._key;
    if (!hass?.callWS || !entityId || !key) return;
    if (this._fetchedKey === key) return;
    this._fetchedKey = key;
    fetchStateHistory(
      hass,
      entityId,
      new Date(now - LOOKBACK_MS),
      new Date(now),
    )
      .then((rows) => {
        if (this._key !== key) return;
        this._resolved = true;
        const start = lastOnClusterStart(rows, SESSION_GAP_MS);
        // The recorded cluster start is exact; keep a live one if history has
        // nothing (recorder gap, entity not recorded).
        if (start !== undefined) {
          this._start = start;
          this.onFound();
        }
      })
      .catch(() => {
        if (this._key === key) this._resolved = true;
      });
  }

  private _clearSession(): void {
    this._start = undefined;
    this._fetchedKey = undefined;
    this._resolved = false;
  }
}
