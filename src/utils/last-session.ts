// The most recent session's start, end and cost, shared by the card and the
// badge: exact from the recorder history while it is still retained, otherwise
// from the hour in which the session counter last increased, marked approximate.
// The integration's last-session duration gives the length either way.

import type {
  CostDisplay,
  Hass,
  LastSessionField,
  LastSessionSnapshot,
  SaunaState,
} from "../types";
import { fetchLastSession } from "./history";
import { formatCost, type CostOptions } from "./costs";
import { StatisticTracker, lastIncreaseTime } from "./statistics";
import { entityUnit } from "./units";
import { formatSessionTime } from "../status";

/** Every field, in catalog order. */
export const LAST_SESSION_FIELDS: readonly LastSessionField[] = [
  "start",
  "end",
  "cost",
];

/** The field behind an item key, or undefined. */
export function lastSessionFieldOfItem(
  item: string | undefined,
): LastSessionField | undefined {
  switch (item) {
    case "last_session_start":
      return "start";
    case "last_session_end":
      return "end";
    case "last_session_cost":
      return "cost";
    default:
      return undefined;
  }
}

/** How far back the history is searched: Home Assistant's default purge. */
const HISTORY_DAYS = 10;

/**
 * A fixed-period change ending at `end` is complete once the 5 minute
 * short-term statistics covering it are compiled. The recorder writes them
 * every 5 minutes (StatisticsShortTerm.duration in
 * homeassistant/components/recorder/statistics.py), and statistic_during_period
 * reads the period's tail from them, so one more minute covers the compile tick.
 */
const COST_MARGIN_MS = 6 * 60_000;

interface SessionWindow {
  start: number;
  end: number;
  /** True when the times are derived from the counter, not the history. */
  approximate: boolean;
}

export interface LastSessionOptions {
  lang: string;
  cost?: CostOptions;
}

/**
 * Resolves the last session and keeps its cost statistic up to date. Disposed
 * and remade with the other controllers.
 */
export class LastSessionController {
  private _tracker: StatisticTracker;
  private _hass?: Hass;
  private _state: SaunaState | null = null;
  private _visible: ReadonlySet<LastSessionField> = new Set();
  private _opts: LastSessionOptions = { lang: "en" };
  /** The window from the history, when it still has the session. */
  private _exact?: SessionWindow;
  /** The window from the counter's last increase, when the history is gone. */
  private _fallback?: SessionWindow;
  private _fetchKey?: string;
  /** Bumped per history request, so an older answer never overwrites a newer. */
  private _seq = 0;
  private _historyDone = false;
  private _increaseKey?: string;
  private _fetchingIncrease = false;
  private _now = 0;
  private _costReady = false;
  private _snapshot: LastSessionSnapshot = {};
  /** Re-runs the last sync, so an async answer is used at once. */
  private _resync?: () => void;

  constructor(private _onUpdate: () => void) {
    this._tracker = new StatisticTracker(() => {
      this._recompute();
      this._onUpdate();
    });
  }

  get snapshot(): LastSessionSnapshot {
    return this._snapshot;
  }

  get disposed(): boolean {
    return this._tracker.disposed;
  }

  dispose(): void {
    this._tracker.dispose();
  }

  /** Refresh from a hass/config change. */
  sync(
    hass: Hass | undefined,
    state: SaunaState | null,
    visible: ReadonlySet<LastSessionField>,
    opts: LastSessionOptions,
    now = Date.now(),
  ): void {
    this._resync = () => this.sync(hass, state, visible, opts, Date.now());
    this._hass = hass;
    this._state = state;
    this._visible = visible;
    this._opts = opts;
    this._now = now;
    if (!visible.size) {
      this._tracker.sync(hass, "cost", undefined, now);
      this._snapshot = {};
      return;
    }
    this._maybeFetchHistory();
    this._maybeFetchFallback();
    const w = this._window();
    // Only once the statistics can cover the session's end (see COST_MARGIN_MS).
    this._costReady = w !== undefined && now >= w.end + COST_MARGIN_MS;
    const costId = opts.cost?.entities?.total;
    this._tracker.sync(
      hass,
      "cost",
      w && this._costReady && visible.has("cost") && costId
        ? {
            statisticId: costId,
            period: { fixed: { start: w.start, end: w.end } },
          }
        : undefined,
      now,
    );
    this._recompute();
  }

  /** The session window: the history's when it has the session, else the
   * counter-based fallback. */
  private _window(): SessionWindow | undefined {
    return this._exact ?? this._fallback;
  }

  /**
   * Fetch the last completed on→off session from the history, once per
   * session. The power switch follows the whole session (the heating sensor
   * cycles with the thermostat), so it is preferred.
   */
  private _maybeFetchHistory(): void {
    const hass = this._hass;
    const state = this._state;
    const entityId = state?.entities.power ?? state?.entities.heating;
    if (!hass?.callWS || !entityId) return;
    const durId = state?.entities.lastSessionDuration;
    // The duration alone does not change between two sessions of the same
    // length, but the running entity's last change does.
    const key = `${entityId}|${hass.states[entityId]?.last_changed ?? ""}|${durId ? (hass.states[durId]?.last_updated ?? "") : ""}`;
    if (key === this._fetchKey) return;
    this._fetchKey = key;
    this._historyDone = false;
    const seq = ++this._seq;
    const end = new Date();
    const start = new Date(end.getTime() - HISTORY_DAYS * 86_400_000);
    void fetchLastSession(hass, entityId, start, end).then((s) => {
      if (seq !== this._seq) return; // a newer request is out
      this._historyDone = true;
      this._exact = s
        ? { start: s.onTime, end: s.offTime, approximate: false }
        : undefined;
      this._resync?.();
      this._onUpdate();
    });
  }

  /**
   * When the history is purged, take the hour in which the session counter
   * last increased: the session ended within it. One request, kept per
   * counter value.
   */
  private _maybeFetchFallback(): void {
    const hass = this._hass;
    const state = this._state;
    if (!hass?.callWS || !this._historyDone || this._exact) return;
    const duration = state?.lastSessionDuration;
    const countId = state?.entities.records;
    if (duration === undefined || !countId) return;
    const key = `${countId}|${hass.states[countId]?.state ?? ""}`;
    if (key === this._increaseKey || this._fetchingIncrease) return;
    this._increaseKey = key;
    this._fetchingIncrease = true;
    void lastIncreaseTime(hass, countId, this._now).then((end) => {
      this._fetchingIncrease = false;
      this._fallback =
        end === undefined
          ? undefined
          : { start: end - duration * 60_000, end, approximate: true };
      this._resync?.();
      this._onUpdate();
    });
  }

  private _recompute(): void {
    const w = this._window();
    const out: LastSessionSnapshot = {};
    if (w) {
      const text = (t: number): string =>
        formatSessionTime(t, this._opts.lang, this._hass?.config?.time_zone);
      if (this._visible.has("start")) {
        out.start = w.start;
        out.startText = text(w.start);
      }
      if (this._visible.has("end")) {
        out.end = w.end;
        out.endText = text(w.end);
      }
      out.approximate = w.approximate;
      if (this._visible.has("cost") && this._costReady) {
        const change = this._tracker.value("cost");
        if (change !== undefined && change >= 0) {
          const opts = this._opts.cost ?? {};
          const cost: CostDisplay = formatCost(change, {
            lang: this._opts.lang,
            currency: opts.currency,
            showCurrency: opts.showCurrency,
            decimals: opts.decimals,
            sensorUnit: entityUnit(this._hass, opts.entities?.total),
            hassCurrency: this._hass?.config?.currency,
          });
          out.cost = cost;
        }
      }
    }
    this._snapshot = out;
  }
}
