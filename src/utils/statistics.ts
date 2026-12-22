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
import { zonedParts, zonedTimeToUtc } from "./time-zone";

/**
 * A period to aggregate over: a local calendar period, a rolling window, or the
 * whole statistics range (`{ all: true }`, which sends no period at all so the
 * recorder sums since statistics began).
 */
export type StatisticPeriod =
  | { calendar: "day" | "week" | "month" | "year" }
  | { days: number }
  | { all: true }
  | { fixed: { start: number; end?: number } };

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

/** The recorder's finest statistics resolution (StatisticsShortTerm.duration). */
const SHORT_TERM_MS = 5 * 60_000;

/**
 * The WebSocket message for one statistic's change over one period. Exported
 * so tests can pin the wire format.
 */
export function statisticRequest(
  statisticId: string,
  period: StatisticPeriod,
  units?: Record<string, string>,
): HassWsMessage {
  return {
    type: "recorder/statistic_during_period",
    statistic_id: statisticId,
    types: ["change"],
    ...(units ? { units } : {}),
    ...("calendar" in period
      ? { calendar: { period: period.calendar } }
      : "days" in period
        ? { rolling_window: { duration: { days: period.days } } }
        : "fixed" in period
          ? {
              fixed_period: {
                // Home Assistant rounds a start inside a period up to the next
                // one: 16:00:01 drops the whole hour from 16:00, 16:07 the five
                // minutes from 16:05. An aligned start keeps the first period.
                start_time: new Date(
                  Math.floor(period.fixed.start / SHORT_TERM_MS) *
                    SHORT_TERM_MS,
                ).toISOString(),
                ...(period.fixed.end !== undefined
                  ? { end_time: new Date(period.fixed.end).toISOString() }
                  : {}),
              },
            }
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
export type FetchOutcome<T> =
  | { status: "value"; value: T }
  | { status: "empty" }
  | { status: "error" };

/** One scalar statistic read: a number, an empty answer or an error. */
export type StatisticChange = FetchOutcome<number>;

/**
 * Fetch the change of one statistic over one period. Never throws: a failed
 * request is `error`, a successful answer without a finite number is `empty`.
 */
export async function fetchStatisticChange(
  hass: Hass | undefined,
  statisticId: string,
  period: StatisticPeriod,
  units?: Record<string, string>,
): Promise<StatisticChange> {
  if (!hass?.callWS) return { status: "error" };
  let res: { change?: number | null } | undefined;
  try {
    res = await hass.callWS<{ change?: number | null } | undefined>(
      statisticRequest(statisticId, period, units),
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
  if ("fixed" in period)
    return `fixed:${period.fixed.start}:${period.fixed.end ?? ""}`;
  const { year, month, day } = zonedParts(now, timeZone);
  if (period.calendar === "year") return `year:${year}`;
  // 0-based month, like Date.getMonth(), so the key format is unchanged.
  if (period.calendar === "month") return `month:${year}-${month - 1}`;
  if (period.calendar === "day") return `day:${year}-${month - 1}-${day}`;
  // Week: Monday-based, matching the recorder (`weekday()` in statistics.py and
  // WEEKDAYS[0] == "mon" as resolve_period's default).
  const d = new Date(Date.UTC(year, month - 1, day));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return `week:${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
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
  /**
   * Display units to request, keyed by unit class (e.g. `{ energy: "kWh" }`).
   * The recorder converts the answer to them, so a sensor in Wh or MWh still
   * reads correctly. Verified in HA core: `recorder/statistic_during_period`
   * takes `units` (recorder/websocket_api.py, UNIT_SCHEMA) and
   * `statistic_during_period` converts the change to the requested unit of its
   * unit class (recorder/statistics.py, _get_statistic_to_display_unit_converter).
   */
  units?: Record<string, string>;
}

export interface StatisticTrackerOptions<T> {
  /** Minimum time between two requests for one slot (ms). Default 10 s. */
  minInterval?: number;
  /** Revalidate a settled slot this often, so lagging statistics catch up (ms).
   * Default 5 minutes, Home Assistant's own statistics interval. */
  refreshInterval?: number;
  /** How a slot's value is fetched. Defaults to the single statistic change,
   * so a scalar tracker needs no argument; a series (e.g. the month table)
   * passes its own fetch and reuses every rule below. */
  fetch?: (
    hass: Hass | undefined,
    query: StatisticQuery,
  ) => Promise<FetchOutcome<T>>;
}

interface Slot<T> {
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
  value?: T;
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
export class StatisticTracker<T = number> {
  private _slots = new Map<string, Slot<T>>();
  private _hass?: Hass;
  private _minInterval: number;
  private _refreshInterval: number;
  private _fetch: (
    hass: Hass | undefined,
    query: StatisticQuery,
  ) => Promise<FetchOutcome<T>>;
  private _disposed = false;

  constructor(
    private _onUpdate: () => void,
    opts: StatisticTrackerOptions<T> = {},
  ) {
    this._minInterval = opts.minInterval ?? DEFAULT_MIN_INTERVAL;
    this._refreshInterval = opts.refreshInterval ?? DEFAULT_REFRESH_INTERVAL;
    this._fetch =
      opts.fetch ??
      ((hass, q) =>
        fetchStatisticChange(hass, q.statisticId, q.period, q.units) as Promise<
          FetchOutcome<T>
        >);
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
  value(slotId: string): T | undefined {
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

  private _isCurrent(slotId: string, slot: Slot<T>): boolean {
    return this._slots.get(slotId) === slot;
  }

  private _maybeFetch(slotId: string, slot: Slot<T>, now: number): void {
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

  private _fire(slotId: string, slot: Slot<T>, now: number): void {
    const rk = slot.desired;
    const identity = slot.identity;
    const hass = this._hass;
    slot.fired = rk;
    slot.inflight = rk;
    slot.lastFetchAt = now;
    void this._fetch(hass, slot.query).then((v) => {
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

  private _scheduleRefresh(slotId: string, slot: Slot<T>): void {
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

/**
 * One figure a controller should keep: a slot key, the statistic to read and
 * how. Figures that are not on screen are simply not passed.
 */
export interface PeriodStatQuery<K extends string> {
  key: K;
  /** The statistic to read; omit to register only the source entity (the
   * figure then shows another value, such as a lifetime counter). */
  statisticId?: string;
  period: StatisticPeriod;
  /** Extra identity, such as a sensor value that moved. */
  token?: string;
  /** Display units to request, keyed by unit class (e.g. `{ energy: "kWh" }`). */
  units?: Record<string, string>;
  /** Source entity exposed for more-info while the figure is shown. */
  source?: string;
  /** A value read straight from `source`, shown when no statistic answers
   * (an own period sensor, or the integration's last fallback). */
  value?: number;
}

export interface PeriodStatsSnapshot<K extends string> {
  values: Partial<Record<K, number>>;
  entities: Partial<Record<K, string>>;
}

/**
 * Keeps a set of statistics figures up to date, one StatisticTracker slot per
 * key: only the figures passed in sync() are fetched, at most one request per
 * slot and change, and each figure's source entity is exposed for more-info.
 * Feature modules (sessions, energy) build the queries and fold the snapshot
 * into SaunaState, so they share this controller instead of copying it.
 */
export class PeriodStatsController<K extends string> {
  private _tracker: StatisticTracker;
  private _queries = new Map<K, PeriodStatQuery<K>>();
  private _snapshot: PeriodStatsSnapshot<K> = { values: {}, entities: {} };

  constructor(private _onUpdate: () => void) {
    this._tracker = new StatisticTracker(() => {
      this._recompute();
      this._onUpdate();
    });
  }

  get snapshot(): PeriodStatsSnapshot<K> {
    return this._snapshot;
  }

  get disposed(): boolean {
    return this._tracker.disposed;
  }

  /** Point the slots at the figures on screen (called on every hass update). */
  sync(
    hass: Hass | undefined,
    queries: readonly PeriodStatQuery<K>[],
    now = Date.now(),
  ): void {
    const next = new Map<K, PeriodStatQuery<K>>();
    for (const q of queries) next.set(q.key, q);
    // Clear a slot that left the screen, so its value cannot linger.
    for (const key of this._queries.keys()) {
      if (!next.has(key)) this._tracker.sync(hass, key, undefined, now);
    }
    for (const q of queries) {
      this._tracker.sync(
        hass,
        q.key,
        q.statisticId === undefined
          ? undefined
          : {
              statisticId: q.statisticId,
              period: q.period,
              token: q.token,
              units: q.units,
            },
        now,
      );
    }
    this._queries = next;
    this._recompute();
  }

  dispose(): void {
    this._tracker.dispose();
  }

  private _recompute(): void {
    const values: Partial<Record<K, number>> = {};
    const entities: Partial<Record<K, string>> = {};
    for (const [key, q] of this._queries) {
      // A statistic answer wins over the figure's direct fallback; a real
      // zero is kept.
      const v = this._tracker.value(key) ?? q.value;
      if (v !== undefined) values[key] = v;
      // Expose the source only for a figure that can show, like the costs.
      if (v !== undefined && q.source) entities[key] = q.source;
    }
    this._snapshot = { values, entities };
  }
}

const HOUR_MS = 3600_000;

/** The local midnight after the day `ts` is in (DST and month lengths safe). */
function nextDayStart(ts: number, timeZone?: string): number {
  const p = zonedParts(ts, timeZone);
  return zonedTimeToUtc(p.year, p.month, p.day + 1, 0, 0, 0, timeZone);
}

/** The local first midnight of the month after `ts`'s month. */
function nextMonthStart(ts: number, timeZone?: string): number {
  const p = zonedParts(ts, timeZone);
  return zonedTimeToUtc(p.year, p.month + 1, 1, 0, 0, 0, timeZone);
}

/**
 * The first moment of a period, in local time, or undefined for a period with
 * no start (the whole range). Fixed periods return their own start.
 */
export function periodStart(
  period: StatisticPeriod,
  now: number,
  timeZone?: string,
): number | undefined {
  if ("all" in period) return undefined;
  if ("fixed" in period) return period.fixed.start;
  if ("days" in period) return now - period.days * 86_400_000;
  const { year, month, day } = zonedParts(now, timeZone);
  if (period.calendar === "year") {
    return zonedTimeToUtc(year, 1, 1, 0, 0, 0, timeZone);
  }
  if (period.calendar === "month") {
    return zonedTimeToUtc(year, month, 1, 0, 0, 0, timeZone);
  }
  if (period.calendar === "day") {
    return zonedTimeToUtc(year, month, day, 0, 0, 0, timeZone);
  }
  // Week: the Monday of the zoned calendar date.
  const d = new Date(Date.UTC(year, month - 1, day));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return zonedTimeToUtc(
    d.getUTCFullYear(),
    d.getUTCMonth() + 1,
    d.getUTCDate(),
    0,
    0,
    0,
    timeZone,
  );
}

/** One row lookup: its start, or whether the request failed. */
interface RowLookup {
  start?: number;
  failed: boolean;
}

/** The start of the first statistics row in [from, to), or at/after `from`
 * when `to` is omitted. */
async function firstRowStart(
  hass: Hass,
  statisticId: string,
  period: "month" | "day" | "hour",
  from: number,
  to?: number,
): Promise<RowLookup> {
  const callWS = hass.callWS;
  if (!callWS) return { failed: false };
  try {
    const res = await callWS<
      Record<string, Array<{ start?: number | string }>> | undefined
    >({
      type: "recorder/statistics_during_period",
      start_time: new Date(from).toISOString(),
      // Bounded to the row already found: without it the day and hour queries
      // return everything from the first month to now.
      ...(to === undefined ? {} : { end_time: new Date(to).toISOString() }),
      statistic_ids: [statisticId],
      period,
      types: ["change"],
    });
    const start = res?.[statisticId]?.[0]?.start;
    if (typeof start === "number") return { start, failed: false };
    return {
      start: typeof start === "string" ? Date.parse(start) : undefined,
      failed: false,
    };
  } catch {
    return { failed: true };
  }
}

/** One first-statistic answer: where the data safely begins, whether it exists
 * at all, and whether a request failed (worth trying again later). */
export interface FirstStatistic {
  at?: number;
  found: boolean;
  failed: boolean;
}

/**
 * The moment a statistic's data begins, as a safe lower bound: the first row is
 * found by narrowing month, day and hour from the epoch, and the next hour is
 * returned so the bound lies after the true beginning (a period row starts
 * before the data it aggregates). Callers cache a found answer; a failure is
 * told apart from "no statistics" so it can be retried.
 */
export async function firstStatisticTime(
  hass: Hass | undefined,
  statisticId: string,
): Promise<FirstStatistic> {
  if (!hass?.callWS) return { found: false, failed: false };
  const timeZone = hass.config?.time_zone;
  const month = await firstRowStart(hass, statisticId, "month", 0);
  if (month.failed) return { found: false, failed: true };
  if (month.start === undefined) return { found: false, failed: false };
  const day = await firstRowStart(
    hass,
    statisticId,
    "day",
    month.start,
    nextMonthStart(month.start, timeZone),
  );
  if (day.failed) return { found: false, failed: true };
  if (day.start === undefined) {
    return { at: month.start + HOUR_MS, found: true, failed: false };
  }
  const hour = await firstRowStart(
    hass,
    statisticId,
    "hour",
    day.start,
    nextDayStart(day.start, timeZone),
  );
  if (hour.failed) return { found: false, failed: true };
  return {
    at: (hour.start ?? day.start) + HOUR_MS,
    found: true,
    failed: false,
  };
}

/** One last-increase answer: the hour's end, or whether the request failed. */
export interface IncreaseAnswer {
  at?: number;
  failed: boolean;
}

/**
 * The end of the last hour in which a statistic increased, within `searchMs`
 * back from now. Two requests: the day rows (at most one per day) find the last
 * day that moved, then its hour rows find the hour. A failed request is told
 * apart from no increase, so the caller can retry it.
 */
export async function lastIncreaseTime(
  hass: Hass | undefined,
  statisticId: string,
  now: number,
  searchMs = 365 * 86_400_000,
): Promise<IncreaseAnswer> {
  const callWS = hass?.callWS;
  if (!callWS) return { failed: false };
  const rowStart = (row: { start?: number | string }): number | undefined => {
    const start = row.start;
    if (typeof start === "number") return start;
    return typeof start === "string" ? Date.parse(start) : undefined;
  };
  let day: number | undefined;
  try {
    const res = await callWS<
      | Record<
          string,
          Array<{ start?: number | string; change?: number | null }>
        >
      | undefined
    >({
      type: "recorder/statistics_during_period",
      start_time: new Date(now - searchMs).toISOString(),
      statistic_ids: [statisticId],
      period: "day",
      types: ["change"],
    });
    const rows = res?.[statisticId] ?? [];
    for (let i = rows.length - 1; i >= 0; i--) {
      if (typeof rows[i].change === "number" && rows[i].change! > 0) {
        day = rowStart(rows[i]);
        break;
      }
    }
  } catch {
    return { failed: true };
  }
  if (day === undefined) return { failed: false };
  // The day's end is the next local midnight, not day + 24 h: a DST day is 23
  // or 25 hours long, and the next day's first hour must never be read.
  const timeZone = hass.config?.time_zone;
  const p = zonedParts(day, timeZone);
  const dayEnd = zonedTimeToUtc(p.year, p.month, p.day + 1, 0, 0, 0, timeZone);
  try {
    const res = await callWS<
      | Record<
          string,
          Array<{ start?: number | string; change?: number | null }>
        >
      | undefined
    >({
      type: "recorder/statistics_during_period",
      start_time: new Date(day).toISOString(),
      end_time: new Date(dayEnd).toISOString(),
      statistic_ids: [statisticId],
      period: "hour",
      types: ["change"],
    });
    const rows = res?.[statisticId] ?? [];
    for (let i = rows.length - 1; i >= 0; i--) {
      if (typeof rows[i].change === "number" && rows[i].change! > 0) {
        const at = rowStart(rows[i]);
        return at === undefined
          ? { failed: false }
          : { at: at + HOUR_MS, failed: false };
      }
    }
    return { failed: false };
  } catch {
    return { failed: true };
  }
}
