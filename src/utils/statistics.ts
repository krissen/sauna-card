// Recorder statistics, independent of what they are used for: a one-shot fetch
// of one statistic's change over a period, plus a small tracker that keeps the
// number of requests down while hass updates arrive several times a second.
//
// Uses the WebSocket command `recorder/statistic_during_period`. Verified
// against Home Assistant core's recorder websocket_api (`statistic_id`,
// `types`, and the period schema from PERIOD_SCHEMA / resolve_period in
// homeassistant/components/recorder/util.py) and the frontend's own
// `fetchStatistic` (src/data/recorder.ts), which types the response as
// `{ change?: number | null, mean?, min?, max? }`.

import type { Hass, HassWsMessage } from "../types";

/**
 * A period to aggregate over: a local calendar period, a rolling window, or the
 * whole statistics range (`{ all: true }`, which sends no period at all so the
 * recorder sums since statistics began).
 */
export type StatisticPeriod =
  | { calendar: "week" | "month" | "year" }
  | { days: number }
  | { all: true };

/**
 * The calendar and rolling periods offered to statistic-backed items, by short
 * key (the same keys cost figures use). One shared list, so every item group
 * reads the same definitions instead of keeping its own copy.
 */
export const STATISTIC_PERIODS = {
  week: { calendar: "week" },
  month: { calendar: "month" },
  year: { calendar: "year" },
  "7d": { days: 7 },
  "30d": { days: 30 },
  "365d": { days: 365 },
} as const satisfies Record<string, StatisticPeriod>;

export type StatisticPeriodKey = keyof typeof STATISTIC_PERIODS;

/**
 * The WebSocket message for one statistic's change over one period. Exported
 * so tests can pin the wire format.
 */
export function statisticRequest(
  statisticId: string,
  period: StatisticPeriod,
): HassWsMessage {
  return {
    type: "recorder/statistic_during_period",
    statistic_id: statisticId,
    types: ["change"],
    ...("calendar" in period
      ? { calendar: { period: period.calendar } }
      : "days" in period
        ? { rolling_window: { duration: { days: period.days } } }
        : {}),
  };
}

/**
 * The outcome of reading one statistic: a finite value, a successful answer
 * without one, or a request that could not be made (transport error, or no
 * websocket support). The three are kept apart in the return value so a caller
 * can react differently: an error keeps the last amount, an empty answer
 * removes it.
 */
export type StatisticChange =
  | { status: "value"; value: number }
  | { status: "empty" }
  | { status: "error" };

/**
 * Fetch the change of one statistic over one period. Never throws: a failed
 * request is `error`, a successful answer without a finite number is `empty`.
 */
export async function fetchStatisticChange(
  hass: Hass | undefined,
  statisticId: string,
  period: StatisticPeriod,
): Promise<StatisticChange> {
  if (!hass?.callWS) return { status: "error" };
  let res: { change?: number | null } | undefined;
  try {
    res = await hass.callWS<{ change?: number | null } | undefined>(
      statisticRequest(statisticId, period),
    );
  } catch {
    return { status: "error" };
  }
  const change = res?.change;
  return typeof change === "number" && Number.isFinite(change)
    ? { status: "value", value: change }
    : { status: "empty" };
}

/**
 * Identity of the period containing `now`: stable inside one calendar week,
 * month or year, so a shift can be told apart from a value refresh. Rolling
 * windows have no boundary and keep one key (they move with the clock).
 *
 * The calendar is Home Assistant's, not the browser's: the recorder resolves
 * week, month and year in the HA instance's time zone (statistics.py aligns
 * with `dt_util.as_local`, and the week starts on Monday, see
 * `statistics_during_period` and `resolve_period`). `timeZone` is
 * `hass.config.time_zone`; when it is missing or not a valid IANA name the
 * browser's zone is used.
 */
export function periodKey(
  period: StatisticPeriod,
  now: Date,
  timeZone?: string,
): string {
  if ("all" in period) return "all";
  if ("days" in period) return `rolling:${period.days}`;
  const { year, month, day } = zonedDate(now, timeZone);
  if (period.calendar === "year") return `year:${year}`;
  // 0-based month, like Date.getMonth(), so the key format is unchanged.
  if (period.calendar === "month") return `month:${year}-${month - 1}`;
  // Week: Monday-based, matching the recorder (`weekday()` in statistics.py and
  // WEEKDAYS[0] == "mon" as resolve_period's default).
  const d = new Date(Date.UTC(year, month - 1, day));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return `week:${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
}

/** The calendar date `now` has in a time zone (the browser's when absent or
 * invalid). */
function zonedDate(
  now: Date,
  timeZone?: string,
): { year: number; month: number; day: number } {
  const opts: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "numeric",
    day: "numeric",
  };
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat(
      "en-US",
      timeZone ? { ...opts, timeZone } : opts,
    );
  } catch {
    // An invalid IANA name must not break the card: use the browser's zone.
    fmt = new Intl.DateTimeFormat("en-US", opts);
  }
  const parts: Record<string, string> = {};
  for (const p of fmt.formatToParts(now)) {
    if (p.type !== "literal") parts[p.type] = p.value;
  }
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
  };
}

/** What one tracker slot should show. */
export interface StatisticQuery {
  statisticId: string;
  period: StatisticPeriod;
  /**
   * Extra identity, such as a total that moved. When it changes the query is
   * fetched again; when it does not, a request already made is reused.
   */
  token?: string;
}

export interface StatisticTrackerOptions {
  /** Minimum time between two requests for one slot (ms). Default 10 s. */
  minInterval?: number;
  /** Revalidate a settled slot this often, so lagging statistics catch up (ms).
   * Default 5 minutes, Home Assistant's own statistics interval. */
  refreshInterval?: number;
}

interface Slot {
  /**
   * What the kept value belongs to: the statistic and the period. A change
   * (another total sensor, a new week) starts the slot from nothing; a changed
   * token does not, since it only asks for a fresh reading of the same figure.
   */
  identity: string;
  query: StatisticQuery;
  /** Key of the request the inputs currently call for. */
  desired: string;
  /** Key of the last request fired (cleared by the refresh timer). */
  fired?: string;
  /** Key of the request currently on the wire. */
  inflight?: string;
  value?: number;
  failed: boolean;
  lastFetchAt: number;
  fetchTimer?: ReturnType<typeof setTimeout>;
  refreshTimer?: ReturnType<typeof setTimeout>;
}

const DEFAULT_MIN_INTERVAL = 10_000;
const DEFAULT_REFRESH_INTERVAL = 5 * 60_000;

/**
 * Keeps one statistic query per slot up to date with as few requests as
 * possible:
 *
 * - a request is only made when its identity (statistic, period, token) changes;
 * - at most one request per slot is on the wire, and they are spaced by
 *   `minInterval`;
 * - a late answer for an old identity is dropped, so it never overwrites a
 *   newer one;
 * - a failed request keeps the last known value for the same period, and a
 *   period shift starts from nothing;
 * - a settled slot is revalidated every `refreshInterval`, because recorder
 *   statistics can lag the sensor by a few minutes.
 */
export class StatisticTracker {
  private _slots = new Map<string, Slot>();
  private _hass?: Hass;
  private _minInterval: number;
  private _refreshInterval: number;
  private _disposed = false;

  constructor(
    private _onUpdate: () => void,
    opts: StatisticTrackerOptions = {},
  ) {
    this._minInterval = opts.minInterval ?? DEFAULT_MIN_INTERVAL;
    this._refreshInterval = opts.refreshInterval ?? DEFAULT_REFRESH_INTERVAL;
  }

  /**
   * Point a slot at its current query (undefined hides the slot) and fetch if
   * the inputs changed. Called on every hass update; cheap when nothing moved.
   */
  sync(
    hass: Hass | undefined,
    slotId: string,
    query: StatisticQuery | undefined,
    now = Date.now(),
  ): void {
    if (this._disposed) return;
    this._hass = hass;
    if (!query) {
      this._clear(slotId);
      return;
    }
    let slot = this._slots.get(slotId);
    if (!slot) {
      slot = {
        identity: "",
        query,
        desired: "",
        failed: false,
        lastFetchAt: -Infinity,
      };
      this._slots.set(slotId, slot);
    }
    slot.query = query;
    this._maybeFetch(slotId, slot, now);
  }

  /** The last successfully read value for a slot, if any. */
  value(slotId: string): number | undefined {
    return this._slots.get(slotId)?.value;
  }

  /** Whether the latest request for a slot failed. */
  failed(slotId: string): boolean {
    return this._slots.get(slotId)?.failed ?? false;
  }

  /** Whether dispose() has run; the tracker is unusable afterwards. */
  get disposed(): boolean {
    return this._disposed;
  }

  /** Cancel every pending request timer. The tracker is unusable afterwards. */
  dispose(): void {
    this._disposed = true;
    for (const id of [...this._slots.keys()]) this._clear(id);
  }

  private _clear(slotId: string): void {
    const slot = this._slots.get(slotId);
    if (!slot) return;
    if (slot.fetchTimer !== undefined) clearTimeout(slot.fetchTimer);
    if (slot.refreshTimer !== undefined) clearTimeout(slot.refreshTimer);
    this._slots.delete(slotId);
  }

  private _isCurrent(slotId: string, slot: Slot): boolean {
    return this._slots.get(slotId) === slot;
  }

  private _maybeFetch(slotId: string, slot: Slot, now: number): void {
    if (!this._isCurrent(slotId, slot)) return;
    // The one place that decides which period the slot's value may belong to.
    // When it moves on (a week/month/year boundary, or another statistic), the
    // kept value is dropped and the surfaces re-render before any fetch, so a
    // failed fetch can never leave the old amount as the new period's.
    const identity = `${slot.query.statisticId}|${periodKey(
      slot.query.period,
      new Date(now),
      this._hass?.config?.time_zone,
    )}`;
    if (slot.identity !== identity) {
      slot.identity = identity;
      const had = slot.value !== undefined;
      slot.value = undefined;
      slot.failed = false;
      slot.fired = undefined;
      slot.lastFetchAt = -Infinity;
      if (had) this._onUpdate();
    }
    slot.desired = `${identity}|${slot.query.token ?? ""}`;
    // Without websocket support there is nothing to fetch; the identity check
    // above still dropped a value from an older period.
    if (!this._hass?.callWS) return;
    if (slot.desired === slot.fired || slot.inflight !== undefined) return;
    const wait = this._minInterval - (now - slot.lastFetchAt);
    if (wait > 0) {
      if (slot.fetchTimer === undefined) {
        slot.fetchTimer = setTimeout(() => {
          slot.fetchTimer = undefined;
          this._maybeFetch(slotId, slot, Date.now());
        }, wait);
      }
      return;
    }
    this._fire(slotId, slot, now);
  }

  private _fire(slotId: string, slot: Slot, now: number): void {
    const rk = slot.desired;
    const identity = slot.identity;
    const hass = this._hass;
    slot.fired = rk;
    slot.inflight = rk;
    slot.lastFetchAt = now;
    void fetchStatisticChange(
      hass,
      slot.query.statisticId,
      slot.query.period,
    ).then((v) => {
      if (slot.inflight !== rk) return;
      slot.inflight = undefined;
      if (!this._isCurrent(slotId, slot)) return;
      // The answer may have been resolved on the other side of a period
      // boundary: it is then not trusted for the old period. Drop it and ask
      // again for the current one.
      const current = `${slot.query.statisticId}|${periodKey(
        slot.query.period,
        new Date(),
        this._hass?.config?.time_zone,
      )}`;
      if (current !== identity) {
        this._maybeFetch(slotId, slot, Date.now());
        return;
      }
      if (slot.desired !== rk) {
        // A newer identity arrived while this one was out; fetch that instead.
        this._maybeFetch(slotId, slot, Date.now());
        return;
      }
      if (v.status === "error") {
        // Transport error (or no websocket): keep the last known value.
        slot.failed = true;
      } else {
        // The request succeeded: an empty answer is not a failure.
        slot.failed = false;
        if (v.status === "empty") {
          // No number to show: remove the amount and redraw.
          if (slot.value !== undefined) {
            slot.value = undefined;
            this._onUpdate();
          }
        } else if (v.value !== slot.value) {
          slot.value = v.value;
          this._onUpdate();
        }
      }
      this._scheduleRefresh(slotId, slot);
    });
  }

  private _scheduleRefresh(slotId: string, slot: Slot): void {
    if (slot.refreshTimer !== undefined) return;
    slot.refreshTimer = setTimeout(() => {
      slot.refreshTimer = undefined;
      if (!this._isCurrent(slotId, slot)) return;
      // Force the same query out again: the recorder may have caught up since.
      slot.fired = undefined;
      this._maybeFetch(slotId, slot, Date.now());
    }, this._refreshInterval);
  }
}
