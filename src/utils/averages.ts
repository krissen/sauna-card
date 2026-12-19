// Average session figures shared by the card and the badge: length, energy and
// cost per session over one chosen period. Each average is the sum over a
// window divided by the sessions in exactly that window, and the window never
// starts before both series have statistics.

import type {
  AverageKey,
  AveragePeriod,
  AverageSnapshot,
  Hass,
} from "../types";
import {
  PeriodStatsController,
  STATISTIC_PERIODS,
  firstStatisticTime,
  periodStart,
  type PeriodStatQuery,
  type StatisticPeriod,
} from "./statistics";
import { formatCost, numericEntityState, type CostOptions } from "./costs";
import { entityUnit } from "./units";
import { numberDisplay } from "./number-format";
import { FetchGate } from "./fetch-gate";
import { ENERGY_UNITS } from "./energy";
import { TIME_UNITS } from "./time";

/** How long a first-statistic answer (found, empty or failed) is trusted
 * before asking again: the same five minutes as the tracker's revalidation of
 * a settled query. */
const REFRESH_MS = 5 * 60_000;

/** A found first-statistics moment is revalidated at most this often: importing
 * older statistics is rare. An empty or failed answer keeps REFRESH_MS. */
const FOUND_REFRESH_MS = 24 * 60 * 60_000;

/** The period choices, default first. */
export const AVERAGE_PERIOD_CHOICES: readonly AveragePeriod[] = [
  "total",
  "week",
  "month",
  "year",
  "7d",
  "30d",
  "365d",
];

/** Every average figure, in catalog order. */
export const AVERAGE_KEYS: readonly AverageKey[] = ["length", "energy", "cost"];

/** Tracker slot: the session count and the summed figure of one average. */
type AverageSlot = `${AverageKey}:count` | `${AverageKey}:sum`;

/** The average figure behind an item key, or undefined. */
export function averageKeyOfItem(
  item: string | undefined,
): AverageKey | undefined {
  switch (item) {
    case "average_length":
      return "length";
    case "average_energy":
      return "energy";
    case "average_cost":
      return "cost";
    default:
      return undefined;
  }
}

/** The statistics period behind the card's period choice; undefined for the
 * whole range (the default). */
export function averageStatPeriod(
  choice: AveragePeriod | undefined,
): StatisticPeriod | undefined {
  if (!choice || choice === "total") return undefined;
  return STATISTIC_PERIODS[choice];
}

/** Where an average's two series come from. */
export interface AverageSources {
  /** The session count statistic (own total, else records). */
  count?: string;
  /** The summed figure per average. */
  length?: string;
  energy?: string;
  cost?: string;
}

export interface AverageOptions {
  /** The card's period choice and language. */
  choice?: AveragePeriod;
  lang: string;
  /** Cost display options, so the average cost reads like the cost items. */
  cost?: CostOptions;
}

/**
 * Keeps the three averages in sync with hass and the config: it first learns
 * when each series' statistics begin (cached per statistic), then reads sum and
 * count over the intersection of the chosen period and both series.
 */
export class AverageController {
  private _stats: PeriodStatsController<AverageSlot>;
  private _hass?: Hass;
  private _visible: ReadonlySet<AverageKey> = new Set();
  private _opts: AverageOptions = { lang: "en" };
  private _sources: AverageSources = {};
  /** First statistics moment per statistic id, once one was found. */
  private _firsts = new Map<string, number>();
  /** One gate per statistic: when may the first-statistic moment be asked
   * again, counted from the last answer whatever it said. */
  private _gates = new Map<string, FetchGate>();
  private _snapshot: AverageSnapshot = {};
  /** Per figure, the common window's start when it is later than the period's. */
  private _since: Partial<Record<AverageKey, number>> = {};
  /** Re-runs the last sync, so an async first-statistic answer is used at once. */
  private _resync?: () => void;

  constructor(private _onUpdate: () => void) {
    this._stats = new PeriodStatsController<AverageSlot>(() => {
      this._recompute();
      this._onUpdate();
    });
  }

  get snapshot(): AverageSnapshot {
    return this._snapshot;
  }

  get disposed(): boolean {
    return this._stats.disposed;
  }

  dispose(): void {
    this._stats.dispose();
  }

  /** Refresh from a hass/config change. */
  sync(
    hass: Hass | undefined,
    sources: AverageSources,
    visible: ReadonlySet<AverageKey>,
    opts: AverageOptions,
    now = Date.now(),
  ): void {
    this._resync = () => this.sync(hass, sources, visible, opts, Date.now());
    this._hass = hass;
    this._sources = sources;
    this._visible = visible;
    this._opts = opts;
    const chosen = averageStatPeriod(opts.choice);
    const start = chosen
      ? periodStart(chosen, now, hass?.config?.time_zone)
      : undefined;
    const queries: Array<PeriodStatQuery<AverageSlot>> = [];
    const since: Partial<Record<AverageKey, number>> = {};
    for (const key of AVERAGE_KEYS) {
      if (!visible.has(key)) continue;
      const sumId = this._sumSource(key);
      const countId = sources.count;
      if (!sumId || !countId) continue;
      const firstCount = this._firstOf(hass, countId, now);
      const firstSum = this._firstOf(hass, sumId, now);
      // Wait until both series' beginning is known.
      if (firstCount === undefined || firstSum === undefined) continue;
      const from = Math.max(start ?? 0, firstCount, firstSum);
      if (from >= now) continue;
      // With both series older than the period, ask for the period itself:
      // its key is stable (a rolling window does not move) and Home Assistant
      // resolves it in its own time zone. A fixed window is only needed when
      // the data starts later, and it is then named to the user.
      const calendar = chosen !== undefined && from === start;
      const window: StatisticPeriod = calendar
        ? chosen
        : { fixed: { start: from } };
      if (!calendar && from > (start ?? 0)) since[key] = from;
      queries.push({
        key: `${key}:count`,
        statisticId: countId,
        period: window,
        token: this._token(hass, countId),
      });
      queries.push({
        key: `${key}:sum`,
        statisticId: sumId,
        period: window,
        token: this._token(hass, sumId),
        // Ask for the display unit, so a sensor in another unit still reads
        // correctly (the recorder converts per unit class).
        units:
          key === "energy"
            ? ENERGY_UNITS
            : key === "length"
              ? TIME_UNITS
              : undefined,
      });
    }
    this._since = since;
    this._stats.sync(hass, queries, now);
    this._recompute();
  }

  /** The sensor behind a summed average: an own total, else the integration's. */
  private _sumSource(key: AverageKey): string | undefined {
    if (key === "length") return this._sources.length;
    if (key === "energy") return this._sources.energy;
    return this._sources.cost;
  }

  private _token(hass: Hass | undefined, id: string): string | undefined {
    const v = numericEntityState(hass, id);
    return v === undefined ? undefined : String(v);
  }

  /** The moment a statistic begins (undefined while pending). A found moment
   * is revalidated at the tracker's refresh pace, because an import of older
   * statistics can move it earlier; an empty or failed answer is retried at
   * the same pace. One timestamp per statistic, set when the answer arrives,
   * governs the next attempt whatever the outcome, so a reply can never
   * trigger itself in a loop. */
  private _firstOf(
    hass: Hass | undefined,
    id: string,
    now: number,
  ): number | undefined {
    const at = this._firsts.get(id);
    let gate = this._gates.get(id);
    if (!gate) {
      gate = new FetchGate(REFRESH_MS);
      this._gates.set(id, gate);
    }
    if (!gate.mayAsk(now)) return at;
    gate.asked();
    void firstStatisticTime(hass, id).then((res) => {
      // From the answer's arrival, not the question's; a found moment is
      // trusted for a day.
      gate.settled(Date.now(), res.found ? FOUND_REFRESH_MS : REFRESH_MS);
      if (res.found && res.at !== undefined) {
        // A later answer can only be the same or earlier; keep the earliest.
        this._firsts.set(id, Math.min(at ?? Infinity, res.at));
      }
      this._resync?.();
      this._onUpdate();
    });
    return at;
  }

  private _recompute(): void {
    const values = this._stats.snapshot.values;
    const out: AverageSnapshot = {};
    const since: Partial<Record<AverageKey, number>> = {};
    for (const key of AVERAGE_KEYS) {
      if (!this._visible.has(key)) continue;
      const count = values[`${key}:count`];
      const sum = values[`${key}:sum`];
      if (count === undefined || count <= 0 || sum === undefined) continue;
      const avg = sum / count;
      if (this._since[key] !== undefined) since[key] = this._since[key];
      if (key === "length") {
        out.length = avg;
      } else if (key === "energy") {
        out.energy = avg;
      } else {
        const opts = this._opts.cost ?? {};
        const num = numberDisplay(this._hass, this._opts.lang);
        out.cost = formatCost(avg, {
          lang: this._opts.lang,
          locale: num.locale,
          plain: num.plain,
          currency: opts.currency,
          showCurrency: opts.showCurrency,
          decimals: opts.decimals,
          sensorUnit: entityUnit(this._hass, opts.entities?.total),
          hassCurrency: this._hass?.config?.currency,
        });
      }
    }
    if (Object.keys(since).length) out.since = since;
    this._snapshot = out;
  }
}
