// Session counts shared by the card and the badge. Today and this week come
// straight from the integration's own sensors; this month, this year and the
// lifetime total are read from the records sensor's recorder statistics (see
// utils/statistics). The statistics cover visits since Home Assistant began
// storing them for the sensor (also before this version of the card) and
// survive the sensor starting over from zero.

import type { Hass, SaunaState, SessionStatKey } from "../types";
import {
  StatisticTracker,
  STATISTIC_PERIODS,
  type StatisticPeriod,
} from "./statistics";
import { numericEntityState } from "./costs";

/** Figures read from statistics, in catalog order. */
export const SESSION_STAT_KEYS: readonly SessionStatKey[] = [
  "month",
  "year",
  "7d",
  "30d",
  "365d",
  "total",
];

/** The statistics period behind each figure, from the shared period list. The
 * total sends no period: the recorder then sums since statistics began, so a
 * reset sensor loses nothing. */
export const SESSION_STAT_PERIODS: Record<SessionStatKey, StatisticPeriod> = {
  month: STATISTIC_PERIODS.month,
  year: STATISTIC_PERIODS.year,
  "7d": STATISTIC_PERIODS["7d"],
  "30d": STATISTIC_PERIODS["30d"],
  "365d": STATISTIC_PERIODS["365d"],
  total: { all: true },
};

/** The statistics figure behind an item key, or undefined when the item does
 * not read statistics. `records` is the old name for `sessions_total`. */
export function sessionStatKeyOfItem(
  item: string | undefined,
): SessionStatKey | undefined {
  switch (item) {
    case "sessions_month":
      return "month";
    case "sessions_year":
      return "year";
    case "sessions_7d":
      return "7d";
    case "sessions_30d":
      return "30d";
    case "sessions_365d":
      return "365d";
    case "sessions_total":
    case "records":
      return "total";
    default:
      return undefined;
  }
}

/** Logical key in SaunaState.entities for a statistics-backed item's source
 * entity, so a readout can open more-info for the sensor its count came from
 * (filled in by the controller, like the cost items). */
export function sessionEntityKey(key: SessionStatKey): string {
  return `sessions${key.charAt(0).toUpperCase()}${key.slice(1)}`;
}

export interface SessionSnapshot {
  /** Statistics-derived counts, only those that could be read. */
  stats: Partial<Record<SessionStatKey, number>>;
  /** sessionEntityKey → source entity id, for more-info. */
  entities: Record<string, string>;
}

/**
 * Keeps the statistics-backed session counts in sync with hass and the config.
 * One instance per element, like CostsController: `sync` on every update,
 * `snapshot` when rendering, `dispose` when the element is disconnected.
 */
export class SessionStatsController {
  private _tracker: StatisticTracker;
  private _state: SaunaState | null = null;
  private _visible: ReadonlySet<SessionStatKey> = new Set();
  private _snapshot: SessionSnapshot = { stats: {}, entities: {} };

  constructor(private _onUpdate: () => void) {
    this._tracker = new StatisticTracker(() => {
      this._recompute();
      this._onUpdate();
    });
  }

  get snapshot(): SessionSnapshot {
    return this._snapshot;
  }

  get disposed(): boolean {
    return this._tracker.disposed;
  }

  /**
   * Refresh from a hass/state change. Month and year are fetched while they are
   * shown and the records sensor is readable; the lifetime total only when the
   * integration has no lifetime counter of its own (that one is preferred) and
   * the records sensor exists.
   */
  sync(
    hass: Hass | undefined,
    state: SaunaState | null,
    visible: ReadonlySet<SessionStatKey>,
    now = Date.now(),
  ): void {
    this._state = state;
    this._visible = visible;
    const recordsId = state?.entities.records;
    const recordsValue = numericEntityState(hass, recordsId);
    for (const key of SESSION_STAT_KEYS) {
      const wanted =
        visible.has(key) &&
        recordsId !== undefined &&
        recordsValue !== undefined &&
        (key !== "total" || state?.totalSessions === undefined);
      this._tracker.sync(
        hass,
        key,
        wanted
          ? {
              statisticId: recordsId,
              period: SESSION_STAT_PERIODS[key],
              token: String(recordsValue),
            }
          : undefined,
        now,
      );
    }
    this._recompute();
  }

  dispose(): void {
    this._tracker.dispose();
  }

  private _recompute(): void {
    const stats: Partial<Record<SessionStatKey, number>> = {};
    const entities: Record<string, string> = {};
    const recordsId = this._state?.entities.records;
    for (const key of SESSION_STAT_KEYS) {
      if (!this._visible.has(key)) continue;
      const v = this._tracker.value(key);
      if (v !== undefined) stats[key] = v;
      // The sensor the shown figure comes from: the records sensor the
      // statistics read, or for the total the integration's lifetime counter
      // first. Set whenever the figure is visible, so the tile can open it
      // even when only the records fallback shows.
      const source =
        key === "total" && this._state?.totalSessions !== undefined
          ? (this._state.entities.totalSessions ?? recordsId)
          : recordsId;
      if (source) entities[sessionEntityKey(key)] = source;
    }
    this._snapshot = { stats, entities };
  }
}

/** The extra state the session layer folds into SaunaState before rendering. */
export function withSessions(
  state: SaunaState,
  snapshot: SessionSnapshot,
): SaunaState {
  return {
    ...state,
    sessionStats: snapshot.stats,
    entities: { ...state.entities, ...snapshot.entities },
  };
}
