// Status + item metadata shared by the card and the badge. Keeping the icon and
// label maps here (rather than inline in the card) lets the badge render the
// same status vocabulary without duplicating it.
import type {
  CostKey,
  NumberDisplay,
  EnergyStatKey,
  SaunaState,
  SaunaStatus,
  TimeStatKey,
} from "./types";
import { fromCelsius } from "./utils/temperature";
import { costEntityKey } from "./utils/costs";
import { sessionEntityKey } from "./utils/sessions";
import { energyEntityKey } from "./utils/energy";
import { timeEntityKey } from "./utils/time";
import { formatClock, formatSessionTime } from "./utils/datetime";
import { formatNumber } from "./utils/number-format";

/** What the status shows: the sauna status, "stopping" until the heater confirms
 * a stop, or "cooling" for an off sauna still above the cooldown limit. */
export type DisplayStatus = SaunaStatus | "stopping" | "cooling";

export const displayStatus = (s: SaunaState): DisplayStatus =>
  s.stopping ? "stopping" : s.cooling ? "cooling" : s.status;

export const STATUS_ICON: Record<DisplayStatus, string> = {
  off: "mdi:power",
  stopping: "mdi:power-standby",
  cooling: "mdi:snowflake",
  heating: "mdi:fire",
  ready: "mdi:check-circle",
  idle: "mdi:timer-sand-empty",
  unknown: "mdi:help-circle",
};

export const STATUS_KEY: Record<DisplayStatus, string> = {
  off: "state.off",
  stopping: "state.stopping",
  cooling: "state.cooling",
  heating: "state.heating",
  ready: "state.ready",
  idle: "state.idle",
  unknown: "common.unknown",
};

/** Translate function shape (a bound `t` with the locale already applied). */
export type TFn = (
  key: string,
  vars?: Record<string, string | number>,
) => string;

/** A value the badge can show, split so the unit can be styled separately. */
export interface ItemValue {
  text: string;
  unit?: string;
}

/**
 * Every value the card/badge can surface, covering all data the harvia_sauna
 * integration normalizes into SaunaState. Selectable in any layout's slots.
 */
export type BadgeItemKey =
  | "status"
  | "current_temp"
  | "target_temp"
  | "eta"
  | "ready_at"
  | "humidity"
  | "target_humidity"
  | "temp_trend"
  | "remaining"
  | "session_length"
  | "power"
  | "energy"
  | "energy_week"
  | "energy_month"
  | "energy_year"
  | "energy_7d"
  | "energy_30d"
  | "energy_365d"
  | "energy_total"
  | "cost_start"
  | "cost_total"
  | "cost_week"
  | "cost_month"
  | "cost_year"
  | "cost_7d"
  | "cost_30d"
  | "cost_365d"
  | "sessions"
  | "sessions_week"
  | "sessions_month"
  | "sessions_year"
  | "sessions_7d"
  | "sessions_30d"
  | "sessions_365d"
  | "sessions_total"
  | "time_today"
  | "time_week"
  | "time_month"
  | "time_year"
  | "time_7d"
  | "time_30d"
  | "time_365d"
  | "time_total"
  | "average_length"
  | "average_energy"
  | "average_cost"
  | "last_session_start"
  | "last_session_end"
  | "last_session_cost"
  | "last_session_duration"
  | "last_session_max_temp"
  | "last_session_energy"
  | "records"
  | "record_max_temp"
  | "record_duration"
  | "aroma_level"
  | "wifi"
  | "cloud_connection"
  | "door"
  | "heating"
  | "steam"
  | "power_switch"
  | "light"
  | "fan"
  | "steamer"
  | "aroma"
  | "dehumidifier"
  | "auto_light"
  | "auto_fan"
  | "ambilight"
  | "planned_start"
  | "heater_power_actual"
  | "main_sensor_temp"
  | "ext_sensor_temp"
  | "panel_temp"
  | "status_codes"
  | "active_profile"
  | "heat_on_counter"
  | "steam_on_counter"
  | "ph1_relay_counter"
  | "ph2_relay_counter"
  | "ph3_relay_counter"
  | "total_hours"
  | "total_bathing_hours"
  | "total_sessions"
  | "remote_allowed"
  | "safety_relay"
  | "screen_lock";

/** Order used wherever the full item set is offered (editor, defaults). */
export const BADGE_ITEM_KEYS: BadgeItemKey[] = [
  "status",
  "current_temp",
  "target_temp",
  "eta",
  "ready_at",
  "humidity",
  "target_humidity",
  "temp_trend",
  "remaining",
  "session_length",
  "power",
  "energy",
  "energy_week",
  "energy_month",
  "energy_year",
  "energy_7d",
  "energy_30d",
  "energy_365d",
  "energy_total",
  "cost_start",
  "cost_total",
  "cost_week",
  "cost_month",
  "cost_year",
  "cost_7d",
  "cost_30d",
  "cost_365d",
  "sessions",
  "sessions_week",
  "sessions_month",
  "sessions_year",
  "sessions_7d",
  "sessions_30d",
  "sessions_365d",
  "sessions_total",
  "time_today",
  "time_week",
  "time_month",
  "time_year",
  "time_7d",
  "time_30d",
  "time_365d",
  "time_total",
  "average_length",
  "average_energy",
  "average_cost",
  "last_session_duration",
  "last_session_max_temp",
  "last_session_energy",
  "last_session_start",
  "last_session_end",
  "last_session_cost",
  "record_max_temp",
  "record_duration",
  "aroma_level",
  "wifi",
  "cloud_connection",
  "door",
  "heating",
  "steam",
  "power_switch",
  "light",
  "fan",
  "steamer",
  "aroma",
  "dehumidifier",
  "auto_light",
  "auto_fan",
  "ambilight",
  "planned_start",
  "heater_power_actual",
  "main_sensor_temp",
  "ext_sensor_temp",
  "panel_temp",
  "status_codes",
  "active_profile",
  "heat_on_counter",
  "steam_on_counter",
  "ph1_relay_counter",
  "ph2_relay_counter",
  "ph3_relay_counter",
  "total_hours",
  "total_bathing_hours",
  "total_sessions",
  "remote_allowed",
  "safety_relay",
  "screen_lock",
];

export interface BadgeItemDef {
  /** mdi icon (may depend on state, e.g. status or door). */
  icon: (s: SaunaState) => string;
  /** i18n key for the item's human label (editor + optional badge label). */
  labelKey: string;
  /** Display value, or null when the underlying datum is absent (item hidden). */
  value: (s: SaunaState, tr: TFn) => ItemValue | null;
  /** Ring progress 0..1 for gauge visuals, or undefined when not gaugeable. */
  progress?: (s: SaunaState) => number | undefined;
  /** Whether the icon and value should be tinted by the sauna status colour.
   * (The ring gauge always derives its colour from the status, independently.) */
  statusTinted?: boolean;
  /**
   * Logical key into `SaunaState.entities` for the entity this item reads, so a
   * readout can open HA's more-info dialog for it. Omitted for derived values
   * (e.g. `eta`) that have no backing entity; those stay non-clickable.
   */
  entityKey?: string;
  /**
   * Another item that makes sense in this one's place when it has no value
   * (e.g. the session length for the remaining time while the sauna is off).
   * The renderer shows that item's own name, value, icon and entity.
   */
  alternative?: (s: SaunaState) => BadgeItemKey | undefined;
}

const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));

/** currentTemp / targetTemp as a 0..1 ratio, when both are known and target > 0. */
function heatProgress(s: SaunaState): number | undefined {
  if (s.currentTemp === undefined || !s.targetTemp || s.targetTemp <= 0) {
    return undefined;
  }
  return clamp01(s.currentTemp / s.targetTemp);
}

// The degree sign rides along in the value text (full size, naturally
// top-aligned like the card), not as a shrunk trailing unit. Values are °C
// internally and shown in Home Assistant's unit.
const temp = (s: SaunaState, v: number | undefined): ItemValue | null =>
  v === undefined
    ? null
    : {
        text: `${formatNumber(
          Math.round(fromCelsius(v, s.tempUnit)),
          s.numberDisplay,
        )}°`,
      };

type Get<T> = (s: SaunaState) => T | undefined;

/** Numeric value with an optional unit; null when the datum is absent. */
function numVal(
  get: Get<number>,
  unit?: string,
  dec = 0,
): (s: SaunaState) => ItemValue | null {
  return (s) => {
    const v = get(s);
    if (v === undefined) return null;
    const text = dec
      ? formatNumber(v, s.numberDisplay, {
          minimumFractionDigits: dec,
          maximumFractionDigits: dec,
        })
      : formatNumber(Math.round(v), s.numberDisplay);
    return unit ? { text, unit } : { text };
  };
}

/** Whole-minute value with the compact "min" unit (identical across locales). */
const minutesVal = (get: Get<number>): ((s: SaunaState) => ItemValue | null) =>
  numVal(get, "min");

/** A pass length: whole minutes, marked "~" when the heat-up was taken off. */
const passLengthVal =
  (get: Get<number>): ((s: SaunaState) => ItemValue | null) =>
  (s) => {
    const v = get(s);
    if (v === undefined) return null;
    return {
      text: `${s.passLengthApprox ? "~" : ""}${formatNumber(
        Math.round(v),
        s.numberDisplay,
      )}`,
      unit: "min",
    };
  };

/** On/off value from a boolean field, localized; null when absent. */
function boolVal(
  get: Get<boolean>,
): (s: SaunaState, tr: TFn) => ItemValue | null {
  return (s, tr) => {
    const v = get(s);
    return v === undefined
      ? null
      : { text: tr(v ? "common.on" : "common.off") };
  };
}

/**
 * A fixed-icon on/off item reading an auxiliary switch by logical key. `key`
 * indexes `s.switches`; `entityKey` indexes `s.entities` for more-info and
 * defaults to `key` (they differ only where the entities map uses camelCase,
 * e.g. auto_light → autoLight).
 */
function switchItem(
  key: string,
  icon: string,
  labelKey: string,
  entityKey: string = key,
): BadgeItemDef {
  return {
    icon: () => icon,
    labelKey,
    value: boolVal((s) => s.switches?.[key]),
    entityKey,
  };
}

/** Raw-string value (status codes, profile); null when empty/absent. */
function strVal(get: Get<string>): (s: SaunaState) => ItemValue | null {
  return (s) => {
    const v = get(s);
    return v ? { text: v } : null;
  };
}

/**
 * A cost item: the amount is already formatted by the cost layer (currency and
 * decimals applied), which also fills the source entity for more-info. Hidden
 * when there is no readable source, so a missing sensor never reads as 0.
 */
function costItem(key: CostKey, icon: string, labelKey: string): BadgeItemDef {
  return {
    icon: () => icon,
    labelKey,
    value: (s) => s.costs?.[key] ?? null,
    entityKey: costEntityKey(key),
  };
}

/** A statistics-backed energy item: kWh with one decimal, hidden when the
 * figure is unreadable. The total falls back to the live sensor value; the
 * periods never do. */
function energyStatItem(
  key: EnergyStatKey,
  icon: string,
  labelKey: string,
): BadgeItemDef {
  return {
    icon: () => icon,
    labelKey,
    value: (s) => {
      const v = s.energyStats?.[key];
      return v === undefined
        ? null
        : { text: formatEnergy(v, s.numberDisplay), unit: "kWh" };
    },
    entityKey: energyEntityKey(key),
  };
}

/** A session count as the tiles show it: whole visits. Shared with the month
 * table so the same number looks the same in both. */
export function formatSessions(v: number, d?: NumberDisplay): string {
  return formatNumber(Math.round(v), d);
}

/** An energy figure as the tiles show it: one decimal. The kWh unit is added
 * by the item. Shared with the month table. */
export function formatEnergy(v: number, d?: NumberDisplay): string {
  return formatNumber(v, d, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
}

/** A duration in hours as "45 min" under an hour, else "4 h 30 min", in the
 * card's language. */
export function formatDuration(hours: number, tr: TFn): string {
  const minutes = Math.round(hours * 60);
  if (minutes < 60) return tr("common.duration_min", { minutes });
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0
    ? tr("common.duration_h", { hours: h })
    : tr("common.duration_h_min", { hours: h, minutes: m });
}

/** A sauna time item: hours from the time layer, shown as a duration. */
function timeItem(
  key: TimeStatKey,
  icon: string,
  labelKey: string,
): BadgeItemDef {
  return {
    icon: () => icon,
    labelKey,
    value: (s, tr) => {
      const v = s.timeStats?.[key];
      return v === undefined ? null : { text: formatDuration(v, tr) };
    },
    entityKey: timeEntityKey(key),
  };
}

/** A time from an ISO timestamp; null when absent or unparseable. A clock time
 * by default, or as `format` says, with the display settings folded into the
 * state (the user's 12/24 hour choice and time zone). */
function isoTimeVal(
  get: Get<string>,
  format = formatClock,
): (s: SaunaState) => ItemValue | null {
  return (s) => {
    const iso = get(s);
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    return { text: format(d.getTime(), s.timeDisplay ?? {}) };
  };
}

/** The lifetime session total, in order: the integration's lifetime counter
 * (Fenix), the statistics sum, the records sensor. undefined when none exists,
 * so the item hides instead of showing 0. Resolved by the session layer. */
function sessionsTotalValue(s: SaunaState): ItemValue | null {
  const v = s.sessionsTotal;
  return v === undefined
    ? null
    : { text: formatNumber(Math.round(v), s.numberDisplay) };
}

export const BADGE_ITEMS: Record<BadgeItemKey, BadgeItemDef> = {
  status: {
    icon: (s) => STATUS_ICON[displayStatus(s)],
    labelKey: "label.status",
    value: (s, tr) => ({ text: tr(STATUS_KEY[displayStatus(s)]) }),
    progress: heatProgress,
    statusTinted: true,
    entityKey: "thermostat",
  },
  current_temp: {
    icon: () => "mdi:thermometer",
    labelKey: "label.temperature",
    value: (s) => temp(s, s.currentTemp),
    progress: heatProgress,
    statusTinted: true,
    entityKey: "currentTemperature",
  },
  target_temp: {
    icon: () => "mdi:thermometer-check",
    labelKey: "label.target_temperature",
    value: (s) => temp(s, s.targetTemp),
    entityKey: "thermostat",
  },
  eta: {
    icon: () => "mdi:timer-sand",
    labelKey: "label.eta",
    value: minutesVal((s) => s.readyEtaMinutes),
    // Clickable when the integration's live `time_to_ready` sensor backs it; the
    // local-trend fallback has no entity, so more-info simply won't resolve.
    entityKey: "timeToReady",
  },
  ready_at: {
    icon: () => "mdi:clock-check-outline",
    labelKey: "label.ready_at",
    value: isoTimeVal((s) => s.readyAtIso),
    entityKey: "readyAt",
  },
  humidity: {
    icon: () => "mdi:water-percent",
    labelKey: "label.humidity",
    value: numVal((s) => s.humidity, "%"),
    progress: (s) =>
      s.humidity === undefined ? undefined : clamp01(s.humidity / 100),
    entityKey: "humidity",
  },
  target_humidity: {
    icon: () => "mdi:water-check",
    labelKey: "label.target_humidity",
    value: numVal((s) => s.targetHumidity, "%"),
    entityKey: "targetHumidity",
  },
  temp_trend: {
    icon: (s) =>
      (s.tempTrend ?? 0) < 0 ? "mdi:trending-down" : "mdi:trending-up",
    labelKey: "label.temp_trend",
    // The rate is °C/min internally; show it in HA's unit (×1.8, no offset).
    // The compact label stays "°/min" so °C users see no change.
    value: (s) => {
      if (s.tempTrend === undefined) return null;
      const v = s.tempUnit === "°F" ? s.tempTrend * 1.8 : s.tempTrend;
      return {
        text: `${v > 0 ? "+" : ""}${formatNumber(v, s.numberDisplay, {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        })}`,
        unit: "°/min",
      };
    },
    entityKey: "tempTrend",
  },
  remaining: {
    icon: () => "mdi:timer-outline",
    labelKey: "label.remaining_time",
    // Deliberately compact: "45 min" rather than the localized long form
    // ("45 minutes" / "45 minuter"). "min" is the SI symbol and identical
    // across our locales (en/sv/fi/de), so this needs no separate locale key.
    //
    // The integration's session countdown only populates for HA-initiated
    // sessions; an app-started session reports 0. So: show it when it's a real
    // countdown (> 0); else, while heating, fall back to the derived ready-ETA
    // ("N min" until target) so the tile shows a live timer instead of a
    // misleading "0 min"; else hide.
    value: (s) => {
      const remaining = s.remainingMinutes;
      if (remaining !== undefined && remaining > 0)
        return {
          text: formatNumber(Math.round(remaining), s.numberDisplay),
          unit: "min",
        };
      if (s.status === "heating" && s.readyEtaMinutes !== undefined)
        return {
          text: formatNumber(Math.round(s.readyEtaMinutes), s.numberDisplay),
          unit: "min",
        };
      return null;
    },
    entityKey: "remainingTime",
    // While the sauna is off there is no countdown, but the length a session
    // would have is the value that makes sense then (#76).
    alternative: (s) => (s.status === "off" ? "session_length" : undefined),
  },
  session_length: {
    icon: () => "mdi:timer-cog-outline",
    labelKey: "label.session_length",
    value: minutesVal((s) => s.sessionLength),
    entityKey: "sessionLength",
  },
  power: {
    icon: () => "mdi:flash",
    labelKey: "label.power",
    value: numVal((s) => s.power, "W"),
    entityKey: "powerSensor",
  },
  energy: {
    icon: () => "mdi:lightning-bolt-outline",
    labelKey: "label.energy",
    value: numVal((s) => s.energy, "kWh", 1),
    entityKey: "energy",
  },
  energy_week: energyStatItem("week", "mdi:calendar-week", "label.energy_week"),
  energy_month: energyStatItem(
    "month",
    "mdi:calendar-month",
    "label.energy_month",
  ),
  energy_year: energyStatItem("year", "mdi:calendar", "label.energy_year"),
  energy_7d: energyStatItem("7d", "mdi:calendar-range", "label.energy_7d"),
  energy_30d: energyStatItem("30d", "mdi:calendar-range", "label.energy_30d"),
  energy_365d: energyStatItem(
    "365d",
    "mdi:calendar-range",
    "label.energy_365d",
  ),
  energy_total: energyStatItem(
    "total",
    "mdi:lightning-bolt-outline",
    "label.energy_total",
  ),
  cost_start: costItem("start", "mdi:cash-clock", "label.cost_start"),
  cost_total: costItem("total", "mdi:cash-multiple", "label.cost_total"),
  cost_week: costItem("week", "mdi:calendar-week", "label.cost_week"),
  cost_month: costItem("month", "mdi:calendar-month", "label.cost_month"),
  cost_year: costItem("year", "mdi:calendar", "label.cost_year"),
  cost_7d: costItem("7d", "mdi:calendar-range", "label.cost_7d"),
  cost_30d: costItem("30d", "mdi:calendar-range", "label.cost_30d"),
  cost_365d: costItem("365d", "mdi:calendar-range", "label.cost_365d"),
  sessions: {
    icon: () => "mdi:counter",
    labelKey: "label.sessions_today",
    value: numVal((s) => s.sessionsToday),
    entityKey: "sessionsToday",
  },
  sessions_week: {
    icon: () => "mdi:calendar-week",
    labelKey: "label.sessions_week",
    value: numVal((s) => s.sessionsWeek),
    entityKey: "sessionsWeek",
  },
  sessions_month: {
    icon: () => "mdi:calendar-month",
    labelKey: "label.sessions_month",
    value: (s) => {
      const v = s.sessionStats?.month;
      return v === undefined
        ? null
        : { text: formatSessions(v, s.numberDisplay) };
    },
    entityKey: sessionEntityKey("month"),
  },
  sessions_year: {
    icon: () => "mdi:calendar",
    labelKey: "label.sessions_year",
    value: numVal((s) => s.sessionStats?.year),
    entityKey: sessionEntityKey("year"),
  },
  sessions_7d: {
    icon: () => "mdi:calendar-range",
    labelKey: "label.sessions_7d",
    value: numVal((s) => s.sessionStats?.["7d"]),
    entityKey: sessionEntityKey("7d"),
  },
  sessions_30d: {
    icon: () => "mdi:calendar-range",
    labelKey: "label.sessions_30d",
    value: numVal((s) => s.sessionStats?.["30d"]),
    entityKey: sessionEntityKey("30d"),
  },
  sessions_365d: {
    icon: () => "mdi:calendar-range",
    labelKey: "label.sessions_365d",
    value: numVal((s) => s.sessionStats?.["365d"]),
    entityKey: sessionEntityKey("365d"),
  },
  sessions_total: {
    icon: () => "mdi:counter",
    labelKey: "label.sessions_total",
    value: sessionsTotalValue,
    entityKey: sessionEntityKey("total"),
  },
  time_today: timeItem("today", "mdi:timer-outline", "label.time_today"),
  time_week: timeItem("week", "mdi:timer-outline", "label.time_week"),
  time_month: timeItem("month", "mdi:timer-outline", "label.time_month"),
  time_year: timeItem("year", "mdi:timer-outline", "label.time_year"),
  time_7d: timeItem("7d", "mdi:timer-outline", "label.time_7d"),
  time_30d: timeItem("30d", "mdi:timer-outline", "label.time_30d"),
  time_365d: timeItem("365d", "mdi:timer-outline", "label.time_365d"),
  time_total: timeItem("total", "mdi:clock-outline", "label.time_total"),
  average_length: {
    icon: () => "mdi:timer-outline",
    labelKey: "label.average_length",
    value: (s, tr) => {
      const v = s.averages?.length;
      return v === undefined ? null : { text: formatDuration(v, tr) };
    },
  },
  average_energy: {
    icon: () => "mdi:lightning-bolt-outline",
    labelKey: "label.average_energy",
    value: (s) => {
      const v = s.averages?.energy;
      return v === undefined
        ? null
        : {
            text: formatNumber(v, s.numberDisplay, {
              minimumFractionDigits: 1,
              maximumFractionDigits: 1,
            }),
            unit: "kWh",
          };
    },
  },
  average_cost: {
    icon: () => "mdi:cash-multiple",
    labelKey: "label.average_cost",
    value: (s) => s.averages?.cost ?? null,
  },
  last_session_duration: {
    icon: () => "mdi:history",
    labelKey: "label.last_session",
    value: passLengthVal((s) => s.lastSessionDuration),
    entityKey: "lastSessionDuration",
  },
  last_session_max_temp: {
    icon: () => "mdi:thermometer-high",
    labelKey: "label.last_session_max_temp",
    value: (s) => temp(s, s.lastSessionMaxTemp),
    entityKey: "lastSessionMaxTemp",
  },
  last_session_energy: {
    icon: () => "mdi:lightning-bolt-outline",
    labelKey: "label.last_session_energy",
    value: numVal((s) => s.lastSessionEnergy, "kWh", 1),
    entityKey: "lastSessionEnergy",
  },
  last_session_start: {
    icon: () => "mdi:clock-start",
    labelKey: "label.last_session_start",
    value: (s) =>
      s.lastSession?.startText === undefined
        ? null
        : {
            text: `${s.lastSession.approximate ? "~" : ""}${s.lastSession.startText}`,
          },
  },
  last_session_end: {
    icon: () => "mdi:clock-end",
    labelKey: "label.last_session_end",
    value: (s) =>
      s.lastSession?.endText === undefined
        ? null
        : {
            text: `${s.lastSession.approximate ? "~" : ""}${s.lastSession.endText}`,
          },
  },
  last_session_cost: {
    icon: () => "mdi:cash-clock",
    labelKey: "label.last_session_cost",
    value: (s) => s.lastSession?.cost ?? null,
  },
  records: {
    icon: () => "mdi:trophy-outline",
    labelKey: "label.sessions_total",
    // The old name for sessions_total, kept so existing configs keep working.
    // New configs pick sessions_total; the editor no longer offers this key.
    value: sessionsTotalValue,
    entityKey: sessionEntityKey("total"),
  },
  record_max_temp: {
    icon: () => "mdi:thermometer-high",
    labelKey: "label.record_max_temp",
    value: (s) => temp(s, s.recordMaxTemp),
    entityKey: "records",
  },
  record_duration: {
    icon: () => "mdi:timer-star-outline",
    labelKey: "label.record_duration",
    value: passLengthVal((s) => s.recordDurationMin),
    entityKey: "records",
  },
  aroma_level: {
    icon: () => "mdi:scent",
    labelKey: "label.aroma_level",
    // Harvia exposes aroma level as a 0–100 percentage (number.py: PERCENTAGE).
    value: numVal((s) => s.aromaLevel, "%"),
    entityKey: "aromaLevelSet",
  },
  wifi: {
    icon: () => "mdi:wifi",
    labelKey: "label.wifi",
    value: numVal((s) => s.wifiRssi, "dBm"),
    entityKey: "wifi",
  },
  cloud_connection: {
    icon: (s) =>
      s.cloudConnected === false
        ? "mdi:cloud-off-outline"
        : "mdi:cloud-outline",
    labelKey: "label.cloud_connection",
    value: (s, tr) =>
      s.cloudConnected === undefined
        ? null
        : {
            text: tr(
              s.cloudConnected ? "common.connected" : "common.disconnected",
            ),
          },
    entityKey: "cloudConnection",
  },
  door: {
    // Neutral icon when the door state is unknown, so an absent sensor doesn't
    // masquerade as "closed".
    icon: (s) =>
      s.doorOpen === undefined
        ? "mdi:door"
        : s.doorOpen
          ? "mdi:door-open"
          : "mdi:door-closed",
    labelKey: "label.door",
    value: (s, tr) =>
      s.doorOpen === undefined
        ? null
        : { text: tr(s.doorOpen ? "door.open" : "door.closed") },
    entityKey: "door",
  },
  heating: {
    icon: () => "mdi:fire",
    labelKey: "label.heating",
    value: boolVal((s) => s.heatingActive),
    entityKey: "heating",
  },
  steam: {
    icon: () => "mdi:pot-steam",
    labelKey: "label.steam",
    value: boolVal((s) => s.steamActive),
    entityKey: "steam",
  },
  // The main power switch's on/off state (distinct from `power`, the watt draw).
  // Power reflects the derived session on/off (not the raw switch), so an
  // app-started session — where switch.power stays off — still reads on.
  power_switch: {
    icon: () => "mdi:power",
    labelKey: "control.power",
    value: boolVal((s) => s.powerOn),
    entityKey: "power",
  },
  light: switchItem("light", "mdi:lightbulb", "control.light"),
  fan: switchItem("fan", "mdi:fan", "control.fan"),
  steamer: switchItem("steamer", "mdi:pot-steam-outline", "control.steamer"),
  aroma: switchItem("aroma", "mdi:air-filter", "control.aroma"),
  dehumidifier: switchItem(
    "dehumidifier",
    "mdi:air-humidifier-off",
    "control.dehumidifier",
  ),
  auto_light: switchItem(
    "auto_light",
    "mdi:lightbulb-auto",
    "control.auto_light",
    "autoLight",
  ),
  auto_fan: switchItem(
    "auto_fan",
    "mdi:fan-auto",
    "control.auto_fan",
    "autoFan",
  ),
  ambilight: switchItem("ambilight", "mdi:palette", "control.ambilight"),
  planned_start: {
    icon: () => "mdi:clock-start",
    labelKey: "label.planned_start",
    // With the date unless it is today: a preheat can be days ahead.
    value: isoTimeVal((s) => s.plannedStartIso, formatSessionTime),
    entityKey: "plannedStart",
  },
  heater_power_actual: {
    icon: () => "mdi:flash-outline",
    labelKey: "label.heater_power",
    value: numVal((s) => s.heaterPowerActual, "W"),
    entityKey: "heaterPowerActual",
  },
  main_sensor_temp: {
    icon: () => "mdi:thermometer",
    labelKey: "label.main_sensor_temp",
    value: (s) => temp(s, s.mainSensorTemp),
    entityKey: "mainSensorTemp",
  },
  ext_sensor_temp: {
    icon: () => "mdi:thermometer-lines",
    labelKey: "label.ext_sensor_temp",
    value: (s) => temp(s, s.extSensorTemp),
    entityKey: "extSensorTemp",
  },
  panel_temp: {
    icon: () => "mdi:thermometer",
    labelKey: "label.panel_temp",
    value: (s) => temp(s, s.panelTemp),
    entityKey: "panelTemp",
  },
  status_codes: {
    icon: () => "mdi:alert-circle-outline",
    labelKey: "label.status_codes",
    value: strVal((s) => s.statusCodes),
    entityKey: "statusCodes",
  },
  active_profile: {
    icon: () => "mdi:account-cog-outline",
    labelKey: "label.active_profile",
    value: strVal((s) => s.activeProfile),
    entityKey: "activeProfile",
  },
  heat_on_counter: {
    icon: () => "mdi:counter",
    labelKey: "label.heat_on_counter",
    value: numVal((s) => s.heatOnCounter),
    entityKey: "heatOnCounter",
  },
  steam_on_counter: {
    icon: () => "mdi:counter",
    labelKey: "label.steam_on_counter",
    value: numVal((s) => s.steamOnCounter),
    entityKey: "steamOnCounter",
  },
  ph1_relay_counter: {
    icon: () => "mdi:counter",
    labelKey: "label.ph1_relay_counter",
    value: numVal((s) => s.ph1RelayCounter),
    entityKey: "ph1RelayCounter",
  },
  ph2_relay_counter: {
    icon: () => "mdi:counter",
    labelKey: "label.ph2_relay_counter",
    value: numVal((s) => s.ph2RelayCounter),
    entityKey: "ph2RelayCounter",
  },
  ph3_relay_counter: {
    icon: () => "mdi:counter",
    labelKey: "label.ph3_relay_counter",
    value: numVal((s) => s.ph3RelayCounter),
    entityKey: "ph3RelayCounter",
  },
  total_hours: {
    icon: () => "mdi:clock-outline",
    labelKey: "label.total_hours",
    value: numVal((s) => s.totalHours, "h"),
    entityKey: "totalHours",
  },
  total_bathing_hours: {
    icon: () => "mdi:clock-check-outline",
    labelKey: "label.total_bathing_hours",
    value: numVal((s) => s.totalBathingHours, "h"),
    entityKey: "totalBathingHours",
  },
  total_sessions: {
    icon: () => "mdi:counter",
    labelKey: "label.total_sessions",
    value: numVal((s) => s.totalSessions),
    entityKey: "totalSessions",
  },
  remote_allowed: {
    icon: () => "mdi:remote",
    labelKey: "label.remote_allowed",
    value: boolVal((s) => s.remoteAllowed),
    entityKey: "remoteAllowed",
  },
  safety_relay: {
    icon: () => "mdi:shield-check-outline",
    labelKey: "label.safety_relay",
    value: boolVal((s) => s.safetyRelay),
    entityKey: "safetyRelay",
  },
  screen_lock: {
    icon: () => "mdi:lock-outline",
    labelKey: "label.screen_lock",
    value: boolVal((s) => s.screenLock),
    entityKey: "screenLock",
  },
};

/** Type guard for a badge item key, safe against prototype keys (toString …). */
export function isBadgeItemKey(k: unknown): k is BadgeItemKey {
  return (
    typeof k === "string" &&
    Object.prototype.hasOwnProperty.call(BADGE_ITEMS, k)
  );
}

/** Whether the item has another value to show when it has none. */
export function itemHasAlternative(k: string): boolean {
  return isBadgeItemKey(k) && BADGE_ITEMS[k].alternative !== undefined;
}
