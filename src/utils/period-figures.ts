// Shared resolution of where a periodic figure's value comes from, used by the
// session, energy and time layers: an own sensor for the period, the statistics
// of an own total, or the integration's source.

import type { Hass } from "../types";
import type { PeriodStatQuery, StatisticPeriod } from "./statistics";
import { numericEntityState } from "./costs";

export interface FigureOptions<K extends string> {
  hass?: Hass;
  /** The own-sensor map for this family (config key → entity id). */
  own?: Record<string, string | undefined>;
  key: K;
  /** The own-sensor map key for this figure; none when the family has no own
   * sensor for it (it still follows an own total's statistics). */
  configKey?: string;
  period: StatisticPeriod;
  /** Display units to request, keyed by unit class. */
  units?: Record<string, string>;
  /** Convert a directly read sensor value into display units. Undefined hides
   * the value (an unreadable unit). */
  convert?: (value: number, entityId: string) => number | undefined;
  /** What the integration offers for this figure, used only when no own total
   * is chosen. `direct` is a fallback shown when no statistic answers. */
  fallback?: {
    statisticId?: string;
    token?: string;
    direct?: number;
    source?: string;
  };
}

/**
 * Resolve one figure. An own sensor for the period is read directly. Else an own
 * total, when chosen, is the only source: its statistics, never the
 * integration's values. Else the integration's fallback applies.
 */
export function periodFigure<K extends string>(
  o: FigureOptions<K>,
): PeriodStatQuery<K> {
  const ownSensor = o.configKey ? o.own?.[o.configKey] : undefined;
  if (ownSensor) {
    const raw = numericEntityState(o.hass, ownSensor);
    return {
      key: o.key,
      period: o.period,
      units: o.units,
      source: ownSensor,
      value: raw === undefined || !o.convert ? raw : o.convert(raw, ownSensor),
    };
  }
  const ownTotal = o.own?.total;
  if (ownTotal) {
    const totalValue = numericEntityState(o.hass, ownTotal);
    return {
      key: o.key,
      statisticId: ownTotal,
      period: o.period,
      token: totalValue === undefined ? undefined : String(totalValue),
      units: o.units,
      source: ownTotal,
    };
  }
  const f = o.fallback ?? {};
  return {
    key: o.key,
    statisticId: f.statisticId,
    period: o.period,
    token: f.token,
    units: o.units,
    source: f.source,
    value: f.direct,
  };
}
