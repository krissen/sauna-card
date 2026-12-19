// Cost readouts shared by the card and the badge. The card never computes a
// cost from energy and price: every amount is read from a sensor the user
// chose. Periods without their own sensor are aggregated from the total
// sensor's recorder statistics (see utils/statistics).

import type {
  CostDisplay,
  CostEntities,
  CostKey,
  Hass,
  SaunaState,
} from "../types";
import {
  StatisticTracker,
  STATISTIC_PERIODS,
  type StatisticPeriod,
} from "./statistics";
import { toNumber } from "./numeric";
import { entityUnit } from "./units";
import { numberDisplay } from "./number-format";
import { periodFigure } from "./period-figures";

/** Every cost figure, in catalog order. */
export const COST_KEYS: readonly CostKey[] = [
  "start",
  "total",
  "week",
  "month",
  "year",
  "7d",
  "30d",
  "365d",
];

/** The figures that can be aggregated from the total's statistics. */
export const COST_PERIOD_KEYS = [
  "week",
  "month",
  "year",
  "7d",
  "30d",
  "365d",
] as const;

export type CostPeriodKey = (typeof COST_PERIOD_KEYS)[number];

/** The statistics period behind each period figure: the shared period list. */
export const COST_PERIODS: Record<CostPeriodKey, StatisticPeriod> =
  STATISTIC_PERIODS;

/** Type guard for a cost key (a plain membership test, prototype-safe). */
export function isCostKey(k: unknown): k is CostKey {
  return typeof k === "string" && (COST_KEYS as readonly string[]).includes(k);
}

/** The cost figure behind a catalog item key ("cost_month" → "month"), or
 * undefined when the item is not a cost item. */
export function costKeyOfItem(item: string | undefined): CostKey | undefined {
  if (!item || !item.startsWith("cost_")) return undefined;
  const key = item.slice("cost_".length);
  return isCostKey(key) ? key : undefined;
}

function isPeriodKey(k: CostKey): k is CostPeriodKey {
  return (COST_PERIOD_KEYS as readonly string[]).includes(k);
}

/** Logical key in SaunaState.entities for a cost item's source entity, so a
 * readout can open more-info for the sensor its amount came from. */
export function costEntityKey(key: CostKey): string {
  return `cost${key.charAt(0).toUpperCase()}${key.slice(1)}`;
}

// HA states that mean "no usable value" (mirrors the card's handling).
const UNAVAILABLE = new Set(["unavailable", "unknown", "none", ""]);

/**
 * An entity's numeric state, or undefined when it is absent, unavailable or
 * unreadable. A real zero stays zero, and the whole value must be a number.
 */
export function numericEntityState(
  hass: Hass | undefined,
  entityId: string | undefined,
): number | undefined {
  if (!hass || !entityId) return undefined;
  const st = hass.states[entityId];
  if (!st || UNAVAILABLE.has(st.state)) return undefined;
  return toNumber(st.state);
}

export interface CostFormatOptions {
  /** The card's language, for Intl.NumberFormat. */
  lang: string;
  /** The Intl locale from the user's number format (defaults to the language). */
  locale?: string;
  /** The "none" number format: no grouping. */
  plain?: boolean;
  /** Configured currency, or "auto"/undefined to follow the source. */
  currency?: string;
  /** Show the currency at all (default true). */
  showCurrency?: boolean;
  /** Decimals to show (default 0). */
  decimals?: number;
  /** The source sensor's unit_of_measurement. */
  sensorUnit?: string;
  /** Home Assistant's currency, the last fallback. */
  hassCurrency?: string;
}

/** Try the locale's currency notation for an ISO code; undefined when the code
 * is not one Intl knows (it must never throw). */
function formatWithCurrency(
  value: number,
  currency: string,
  lang: string,
  decimals: number,
  plain = false,
): string | undefined {
  if (!/^[A-Za-z]{3}$/.test(currency)) return undefined;
  try {
    return new Intl.NumberFormat(lang, {
      style: "currency",
      currency: currency.toUpperCase(),
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
      ...(plain ? { useGrouping: false } : {}),
    }).format(value);
  } catch {
    return undefined;
  }
}

/**
 * Format one cost amount in the card's language. A valid ISO currency code
 * uses the locale's currency notation ("25 kr" in Swedish); free text is put
 * after the number ("25 mynt"). An invalid code falls back to that free-text
 * form instead of throwing.
 */
export function formatCost(
  value: number,
  opts: CostFormatOptions,
): CostDisplay {
  const decimals =
    Number.isInteger(opts.decimals) && (opts.decimals ?? 0) >= 0
      ? opts.decimals!
      : 0;
  // The "none" number format: plain digits, no grouping, written in en-US
  // (HA's rule), whatever the language.
  const lang = opts.plain ? "en-US" : (opts.locale ?? opts.lang ?? "en");
  const plain = new Intl.NumberFormat(lang, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    ...(opts.plain ? { useGrouping: false } : {}),
  }).format(value);
  if (opts.showCurrency === false) return { text: plain };
  const currency =
    opts.currency && opts.currency !== "auto"
      ? opts.currency
      : opts.sensorUnit || opts.hassCurrency;
  if (!currency) return { text: plain };
  return {
    text:
      formatWithCurrency(value, currency, lang, decimals, opts.plain) ??
      `${plain} ${currency}`,
  };
}

/** The cost-related subset of a card/badge config. */
export interface CostOptions {
  entities?: CostEntities;
  currency?: string;
  showCurrency?: boolean;
  decimals?: number;
}

export interface CostSnapshot {
  /** Formatted amounts by cost key (only readable, non-negative ones). */
  costs: Partial<Record<CostKey, CostDisplay>>;
  /** costEntityKey → source entity id, for more-info. */
  entities: Record<string, string>;
}

/**
 * Keeps the shown cost figures in sync with hass and the config. One instance
 * per element: `sync` on every update, `snapshot` when rendering, `dispose`
 * when the element is disconnected (a new instance is made on reconnect).
 */
export class CostsController {
  private _tracker: StatisticTracker;
  private _hass?: Hass;
  private _opts: CostOptions = {};
  private _visible: ReadonlySet<CostKey> = new Set();
  private _lang = "en";
  private _snapshot: CostSnapshot = { costs: {}, entities: {} };

  constructor(private _onUpdate: () => void) {
    this._tracker = new StatisticTracker(() => {
      this._recompute();
      this._onUpdate();
    });
  }

  get snapshot(): CostSnapshot {
    return this._snapshot;
  }

  get disposed(): boolean {
    return this._tracker.disposed;
  }

  /**
   * Refresh from a hass/config change. Only periods that are visible and have
   * no own sensor are fetched from statistics.
   */
  sync(
    hass: Hass | undefined,
    opts: CostOptions,
    visible: ReadonlySet<CostKey>,
    lang: string,
    now = Date.now(),
  ): void {
    this._hass = hass;
    this._opts = opts;
    this._visible = visible;
    this._lang = lang;
    const ents = opts.entities ?? {};
    const total = ents.total;
    const totalValue = numericEntityState(hass, total);
    for (const key of COST_PERIOD_KEYS) {
      // An own sensor for the period wins; otherwise the total's statistics,
      // when the total is readable.
      const figure =
        visible.has(key) && totalValue !== undefined
          ? periodFigure({
              hass,
              own: ents,
              key,
              configKey: key,
              period: COST_PERIODS[key],
              fallback: {
                statisticId: total,
                token: String(totalValue),
                source: total,
              },
            })
          : undefined;
      const query =
        figure?.statisticId !== undefined
          ? {
              statisticId: figure.statisticId,
              period: figure.period,
              token: figure.token,
            }
          : undefined;
      this._tracker.sync(hass, key, query, now);
    }
    this._recompute();
  }

  dispose(): void {
    this._tracker.dispose();
  }

  private _recompute(): void {
    const hass = this._hass;
    const opts = this._opts;
    const ents = opts.entities ?? {};
    const costs: Partial<Record<CostKey, CostDisplay>> = {};
    const entities: Record<string, string> = {};
    for (const key of COST_KEYS) {
      // Nothing is looked up for a figure that is not on screen.
      if (!this._visible.has(key)) continue;
      const figure = periodFigure({
        hass,
        own: ents,
        key,
        configKey: key,
        period: isPeriodKey(key) ? COST_PERIODS[key] : { all: true },
        fallback: { statisticId: ents.total, source: ents.total },
      });
      // The chosen sensor is the source, even while it is unavailable: no
      // silent fallback to the statistics of another figure.
      const value = isPeriodKey(key)
        ? (figure.value ?? this._tracker.value(key))
        : figure.value;
      const source = value === undefined ? undefined : figure.source;
      // A negative amount is a correction, not a cost: leave it out.
      if (value === undefined || value < 0) continue;
      costs[key] = formatCost(value, {
        lang: this._lang,
        currency: opts.currency,
        showCurrency: opts.showCurrency,
        decimals: opts.decimals,
        sensorUnit: entityUnit(hass, source),
        hassCurrency: hass?.config?.currency,
        locale: numberDisplay(hass, this._lang).locale,
        plain: numberDisplay(hass, this._lang).plain,
      });
      if (source) entities[costEntityKey(key)] = source;
    }
    this._snapshot = { costs, entities };
  }
}

/** The extra state the cost layer folds into SaunaState before rendering. */
export function withCosts(
  state: SaunaState,
  snapshot: CostSnapshot,
): SaunaState {
  return {
    ...state,
    costs: snapshot.costs,
    entities: { ...state.entities, ...snapshot.entities },
  };
}
