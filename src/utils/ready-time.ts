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
 * One element's session start. It is either observed live (an off → running
 * edge) or recovered once per session from the running entity's history
 * (heat_on, then switch/climate), so a reload or an app/panel start still
 * anchors the graph and the estimate. One instance per element; `track` keeps
 * it pointed at what the element shows and drops a late reply for anything
 * else.
 */
export class SessionStartTracker {
  private _start?: number;
  private _key?: string;
  private _entityId?: string;
  private _fetchedKey?: string;
  private _resolved = false;

  constructor(private readonly onFound: () => void) {}

  /** The known session start (epoch ms). */
  get start(): number | undefined {
    return this._start;
  }

  /** True once a lookup has answered (with or without a start). */
  get resolved(): boolean {
    return this._resolved;
  }

  /** Record a start observed live. */
  observe(start: number): void {
    this._start = start;
    this._resolved = true;
  }

  /** Forget the start and the lookup (the element was re-pointed or removed). */
  reset(): void {
    this._start = undefined;
    this._key = undefined;
    this._entityId = undefined;
    this._fetchedKey = undefined;
    this._resolved = false;
  }

  /** Point the tracker at the device and running entity currently shown. A
   * change drops the previous start and any reply still in flight. */
  track(deviceId: string | undefined, entityId: string | undefined): void {
    const key = `${deviceId ?? ""}|${entityId ?? ""}`;
    if (key === this._key) return;
    const known = this._key !== undefined;
    this._key = key;
    this._entityId = entityId;
    // The first sighting only adopts the key; a later change drops the start.
    if (!known) return;
    this._start = undefined;
    this._fetchedKey = undefined;
    this._resolved = false;
  }

  /** Look the start up from history, once per session. */
  maybeFetch(hass: Hass | undefined, now: number): void {
    const entityId = this._entityId;
    const key = this._key;
    if (this._start !== undefined || !hass?.callWS || !entityId || !key) return;
    if (this._fetchedKey === key) return;
    this._fetchedKey = key;
    fetchStateHistory(
      hass,
      entityId,
      new Date(now - LOOKBACK_MS),
      new Date(now),
    )
      .then((rows) => {
        if (this._key !== key || this._start !== undefined) return;
        this._resolved = true;
        const start = lastOnClusterStart(rows, SESSION_GAP_MS);
        if (start !== undefined) {
          this._start = start;
          this.onFound();
        }
      })
      .catch(() => {
        if (this._key === key) this._resolved = true;
      });
  }
}
