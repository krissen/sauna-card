// Minimal Home Assistant frontend types — only the parts sauna-card reads.

export interface HassEntityState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed?: string;
  last_updated?: string;
}

/** An entry from the frontend entity registry (`hass.entities`). */
export interface HassRegistryEntry {
  entity_id: string;
  device_id?: string | null;
  platform?: string;
  translation_key?: string;
}

export interface HassDevice {
  id: string;
  name?: string | null;
  name_by_user?: string | null;
  model?: string | null;
  manufacturer?: string | null;
  /** Integration identifiers, as `[domain, id]` pairs. For Harvia this carries
   * the cloud device id the `harvia_sauna.*` services expect (distinct from the
   * HA device-registry `id`). */
  identifiers?: Array<[string, string]>;
}

/** A websocket command message; `type` plus arbitrary command-specific fields. */
export interface HassWsMessage {
  type: string;
  [key: string]: unknown;
}

export interface Hass {
  states: Record<string, HassEntityState>;
  entities?: Record<string, HassRegistryEntry>;
  devices?: Record<string, HassDevice>;
  locale?: {
    language?: string;
    /** How to write times: "language", "system", "12" or "24". */
    time_format?: string;
    /** How to write numbers: "language", "system", "comma_decimal",
     * "decimal_comma", "quote_decimal", "space_comma" or "none". */
    number_format?: string;
    /** "local" (the browser's zone) or "server" (Home Assistant's). */
    time_zone?: string;
  };
  language?: string;
  /** The frontend config subset the card reads. `unit_system.temperature` is
   * Home Assistant's display unit (e.g. "°C" or "°F"); absent in older stubs.
   * `currency` is its ISO currency code (e.g. "SEK"), the last fallback for
   * cost values. */
  config?: {
    unit_system?: { temperature?: string };
    currency?: string;
    /** Home Assistant's time zone (IANA name), for calendar periods and the dates
     * shown in the card. */
    time_zone?: string;
  };
  callService?: (
    domain: string,
    service: string,
    data?: Record<string, unknown>,
  ) => Promise<unknown>;
  /** One-shot websocket command (e.g. recorder history). Present on real hass. */
  callWS?: <T>(msg: HassWsMessage) => Promise<T>;
  /** Home Assistant's own formatting of an entity's state (unit, number format,
   * localized state words). Present on real hass; older stubs may lack it. */
  formatEntityState?: (stateObj: HassEntityState, state?: string) => string;
}

/** Logical, model-agnostic sauna status. */
export type SaunaStatus = "off" | "heating" | "ready" | "idle" | "unknown";

/** A temperature unit. Every temperature inside SaunaState is °C; `TempUnit`
 * is Home Assistant's display unit (or the unit a sensor reports in). */
export type TempUnit = "°C" | "°F";

/**
 * A cost figure: the cost of starting now, the total, or one aggregation period.
 * The values always come from sensors in Home Assistant (never from energy ×
 * price in the card).
 */
export type CostKey =
  | "start"
  | "total"
  | "week"
  | "month"
  | "year"
  | "7d"
  | "30d"
  | "365d";

/** Source sensor per cost figure. Periods without their own sensor are read
 * from the total's recorder statistics. */
export type CostEntities = Partial<Record<CostKey, string>>;

/** The period keys an own-sensor map can hold for the statistics-backed item
 * families (sessions, energy, time). `today` only exists for sessions. */
export type PeriodicKey =
  | "today"
  | "total"
  | "week"
  | "month"
  | "year"
  | "7d"
  | "30d"
  | "365d";

/** Own sensors by period, like CostEntities: a period without one is read from
 * the total's recorder statistics, and the integration's source is the last
 * fallback. */
export type PeriodicEntities = Partial<Record<PeriodicKey, string>>;

/** The month table's period: calendar months (the default) or weeks. */
export type MonthTablePeriod = "month" | "week";

/** A column of the month table (see the card's table options). */
export type MonthTableColumn =
  | "sessions"
  | "energy"
  | "cost"
  | "cost_per_session"
  | "sauna_time";

/** A formatted cost amount (currency already applied). */
export interface CostDisplay {
  text: string;
  unit?: string;
}

/**
 * What a row does when it has no value: show another value that makes sense
 * in that state (only where the item has one), show a dash, or hide.
 */
export type EmptyMode = "alternative" | "dash" | "hide";

/**
 * A catalog item as a row, with its own choice for when it has no value.
 * `item` is a catalog key; `empty` absent follows the list's rule.
 */
export interface CatalogTile {
  item: string;
  empty?: EmptyMode;
}

/**
 * A custom sensor shown as a tile or badge value: any entity, optionally
 * renamed and re-iconed. The same entity may appear several times under
 * different names. A custom sensor has no alternative value.
 */
export interface CustomTile {
  entity: string;
  name?: string;
  icon?: string;
  empty?: Exclude<EmptyMode, "alternative">;
}

/**
 * An entry in an ordered tile list (or a single slot): a catalog item key, a
 * catalog item with its own empty choice, or a custom sensor. Plain strings
 * keep every old configuration working.
 */
export type TileEntry = string | CatalogTile | CustomTile;

/**
 * What a row without its own empty choice does when it has no value: a list
 * the user wrote tries the alternative and then dashes; the default list tries
 * it and hides.
 */
export type EmptyFallback = "alternative" | "alternative-or-hide";

/** A statistics-derived session count: this month, this year, a rolling
 * window, or the lifetime total. Today and this week come straight from the
 * integration's sensors. */
export type SessionStatKey = "month" | "year" | "7d" | "30d" | "365d" | "total";

/** A per-session average figure. */
export type AverageKey = "length" | "energy" | "cost";

/** The period an average is computed over; one choice per card. */
export type AveragePeriod =
  | "total"
  | "week"
  | "month"
  | "year"
  | "7d"
  | "30d"
  | "365d";

/** The averages as the average layer resolves them. */
export interface AverageSnapshot {
  /** Average session length, in hours. */
  length?: number;
  /** Average session energy, in kWh. */
  energy?: number;
  /** Average session cost, formatted like the cost items. */
  cost?: CostDisplay;
  /** Per figure, the start of its common window (epoch ms) when it is later
   * than the period's. */
  since?: Partial<Record<AverageKey, number>>;
}

/** A field of the most recent session. */
export type LastSessionField = "start" | "end" | "cost";

/** The most recent session as the last-session layer resolves it. */
export interface LastSessionSnapshot {
  /** Start and end, epoch ms. */
  start?: number;
  end?: number;
  /** The same times, formatted in the card's language and HA's time zone. */
  startText?: string;
  endText?: string;
  /** True when the times come from the duration, not the history. */
  approximate?: boolean;
  /** Cost over the session window, formatted like the cost items. */
  cost?: CostDisplay;
}

/** A statistics-derived energy figure: one calendar or rolling period, or the
 * lifetime total. */
export type EnergyStatKey =
  | "week"
  | "month"
  | "year"
  | "7d"
  | "30d"
  | "365d"
  | "total";

/** A statistics-derived sauna time figure: one calendar or rolling period, or
 * the lifetime total. Values are in hours. */
export type TimeStatKey =
  | "today"
  | "week"
  | "month"
  | "year"
  | "7d"
  | "30d"
  | "365d"
  | "total";

/** What to write times, dates and numbers with: a language, completed by Home
 * Assistant's region and formats, or a locale chosen on the card, used as is. */
export type FormatLang = string | { locale: string };

/** Everything a formatted time or date needs: the card's language, whether to
 * use a 12-hour clock, and the zone to show it in. */
export interface TimeDisplay {
  lang?: string;
  amPm?: boolean;
  timeZone?: string;
}

/** How to write numbers: the Intl locale to use, and whether to skip
 * grouping (Home Assistant's "none"). */
export interface NumberDisplay {
  /** The Intl locale, from the user's number format; undefined follows the
   * runtime's, which is what "system" asks for. */
  locale?: string;
  /** True for the "none" format: plain digits, no grouping. */
  plain?: boolean;
}

/** Card layout, per ADR design directions (status-dashboard is the default). */
export type SaunaLayout = "status-dashboard" | "thermostat-hero" | "compact";

/** Which interactive controls a layout shows. */
export type ControlsMode = "none" | "power" | "power+temp";

/**
 * What the card does when remote start is disallowed and the sauna is off (so a
 * start is what's blocked) — i.e. the mapped "remote control allowed" entity is
 * off, or the door is open (the card blocks the start; whether the heater also
 * refuses depends on the model and its settings). The
 * status pill shows a lock in every case; the difference is how the controls react.
 */
export type RemoteOffAction =
  | "none" // ignore (default)
  | "disable_start" // disable only the start button
  | "lock" // disable all controls (stepper + chips + start)
  | "hide_controls" // display-only (remove the controls)
  | "compact" // switch to the compact layout, start disabled
  | "compact_locked"; // switch to compact, all controls disabled

export interface SaunaCardConfig {
  type: string;
  /** Card title; defaults to the device name. */
  name?: string;
  /** Integration id; auto-detected when omitted. */
  integration?: string;
  /** Device id within the integration; auto-selected when omitted. */
  device_id?: string;
  layout?: SaunaLayout;
  /** Language of the texts; falls back to Home Assistant's. */
  language?: string;
  /** How times, dates and numbers are written, as a locale tag such as
   * "en-GB"; falls back to Home Assistant's settings. */
  locale?: string;
  /** Ordered item keys shown as tiles in the status-dashboard layout. */
  dashboard_tiles?: TileEntry[];
  /** Ordered item keys shown as tiles in the thermostat-hero layout. */
  hero_items?: TileEntry[];
  /** Compact layout's three slots; each value is an item key, a custom sensor,
   * "name" (the device name), or "none"/empty (nothing). Missing slots fall
   * back to the defaults. */
  compact_slots?: { left?: TileEntry; mid?: TileEntry; right?: TileEntry };
  /** Interactive controls shown across layouts (default "power+temp"). */
  controls?: ControlsMode;
  /** Show the main area: the big temperature, target and progress/dial, plus
   * every control and the temperature graphs. When false only the header (name
   * and status badge) and the selected tiles remain, so a card can be
   * statistics-only. Applies to `status-dashboard` and `thermostat-hero`; the
   * compact layout has no main area and ignores it. Default true. */
  show_main?: boolean;
  /** Show the status badge in the header. Applies to `status-dashboard` and
   * `thermostat-hero`, independent of `show_main`; compact picks its status via
   * `compact_slots` and ignores it. It only hides the header badge: the
   * `status` tile item, the remote-off lock behaviour and the warnings are
   * unaffected. Default true. */
  show_status?: boolean;
  /** Show the title (the name) in the header. Same layouts as `show_status`;
   * with both off the header is left out. Default true. */
  show_title?: boolean;
  /** Control chips to show (power, light, fan, steamer). Omitted: all of them,
   * including any added later. Empty: none. The start button, the stepper,
   * presets and preheat are unaffected. */
  buttons?: string[];
  /** Show climate-preset chips when the thermostat exposes presets. Default on;
   * has no effect when the integration has no presets configured. */
  show_presets?: boolean;
  /** Show the smart-preheat scheduling control (v2.8.0). Default off — it is an
   * advanced feature and requires the integration's preheat opt-in. */
  show_preheat?: boolean;
  /** What to do when remote start is disallowed and the sauna is off (so a start
   * is what's blocked): the mapped "remote control allowed" entity is off, or the
   * door is open. The status pill shows a lock in every non-"none" case. Default
   * "disable_start". */
  remote_off_action?: RemoteOffAction;
  /** Show the rising temperature curve while heating (default on). */
  show_heatup_graph?: boolean;
  /** Show the estimated ready time as a forecast on the heat-up graph
   * (default on). Only applies while the graph is shown. */
  show_heatup_forecast?: boolean;
  /** Show the falling temperature curve while cooling down (default on). */
  show_cooldown_graph?: boolean;
  /** Temperature, in Home Assistant's unit (°C or °F), the cooldown tracks
   * toward — roughly room temperature. An explicit value overrides the captured
   * session-start (ambient) temp; when neither is known (e.g. after a page
   * reload) the cooldown falls back to a generic default
   * (DEFAULT_COOLDOWN_TARGET, 25 °C) so it still reconstructs. */
  cooldown_target_temp?: number;
  /** Extend the cooldown curve back over the heatup so it shows the whole session
   * arc — a two-tone curve (orange rising, blue falling). Default on. */
  cooldown_include_heatup?: boolean;
  /** Count the heat-up in the shown pass lengths (last session and record).
   * Default on; off subtracts heat_up_time, never below zero, and marks the
   * value "~". */
  include_heat_up?: boolean;
  /** Make read-only value displays tap-to-open HA's more-info dialog for the
   * underlying entity. Default on. */
  tap_more_info?: boolean;
  /** Manual entity mapping for the "manual" adapter: logical key → entity_id.
   * Only the keys the user maps are present; the card hides everything else. */
  entity_map?: Record<string, string>;
  /** Log a version banner to the console once on load. Absent ⇒ on, so existing
   * configs keep logging; set false to silence. */
  show_version?: boolean;
  /** Emit verbose console.debug logging across detection, controls and graphs.
   * Default off. */
  debug?: boolean;
  /** Cost sensors by figure. A period without its own sensor is read from the
   * total's recorder statistics. */
  cost_entities?: CostEntities;
  /** Own sensors for the session counts, by period (like cost_entities). A
   * period without one is read from the total's statistics; with no own total
   * either, the integration's counters are used. */
  session_entities?: PeriodicEntities;
  /** Own sensors for the energy figures, by period (like cost_entities). */
  energy_entities?: PeriodicEntities;
  /** Own sensors for the sauna time figures, by period (like cost_entities). */
  time_entities?: PeriodicEntities;
  /** The period the average-session items cover (default "total", the whole
   * range). One choice per card. */
  average_period?: AveragePeriod;
  /** Show the cost of a session on the start button (default true). */
  show_start_cost?: boolean;
  /** Show an icon on every tile in `dashboard_tiles` and `hero_items`
   * (default false). Compact and the badge always show icons. */
  show_tile_icons?: boolean;
  /** Currency code or free text; unset or "auto" follows the source sensor's
   * unit, then Home Assistant's currency. */
  cost_currency?: string;
  /** Show the currency on cost values (default true). */
  show_cost_currency?: boolean;
  /** Decimals on cost values (default 0). */
  cost_decimals?: number;
  /** Show the month-by-month table under the tiles (default false). Works
   * with show_main off; not in the compact layout. */
  table?: boolean;
  /** The table's period: "month" (default) or "week". Existing configs keep
   * the month view. */
  table_period?: MonthTablePeriod;
  /** How many periods the table covers, in the chosen period: months
   * (1-36, default 5) or weeks (1-52, default 4, this week included). */
  table_length?: number;
  /** Columns to show, in this order. Default: every column that has data, in
   * the order visits, consumption, cost, cost per visit, sauna time. */
  table_columns?: MonthTableColumn[];
}

/** Badge content selection: the headline, one chosen value, or several. */
export type BadgeContent = "primary" | "single" | "row";

/** Badge appearance for each rendered value. */
export type BadgeVisual =
  | "chip"
  | "icon"
  | "value"
  | "ring_value"
  | "ring_icon"
  | "ring";

/** Where an optional item label sits relative to its value. */
export type BadgeLabelPosition = "right" | "below";

export interface SaunaBadgeConfig {
  type: string;
  /** Temperature, in Home Assistant's unit, below which an off sauna shows
   * Off instead of Cooling down (default 25 °C), as on the card. */
  cooldown_target_temp?: number;
  /** Override label/aria text; defaults to the device name. */
  name?: string;
  /** Integration id; auto-detected when omitted. */
  integration?: string;
  /** Device id within the integration; auto-selected when omitted. */
  device_id?: string;
  /** Language of the texts; falls back to Home Assistant's. */
  language?: string;
  /** How times, dates and numbers are written, as a locale tag such as
   * "en-GB"; falls back to Home Assistant's settings. */
  locale?: string;
  /** What the badge shows (default "primary": status + current temperature). */
  content?: BadgeContent;
  /** How each value is drawn (default "chip": icon + value). */
  visual?: BadgeVisual;
  /** The value shown when content = "single". */
  single_item?: TileEntry;
  /** The values shown when content = "row". */
  items?: TileEntry[];
  /** Show each value's text label. */
  show_label?: boolean;
  /** Label placement when show_label is set. */
  label_position?: BadgeLabelPosition;
  /** Overall size multiplier of the badge pill (default 1). */
  scale?: number;
  /** Manual entity mapping for the "manual" adapter: logical key → entity_id. */
  entity_map?: Record<string, string>;
  /** Log a version banner to the console once on load. Absent ⇒ on, so existing
   * configs keep logging; set false to silence. */
  show_version?: boolean;
  /** Emit verbose console.debug logging. Default off. */
  debug?: boolean;
  /** Cost sensors by figure. A period without its own sensor is read from the
   * total's recorder statistics. */
  cost_entities?: CostEntities;
  /** Own sensors for the session counts, by period (like cost_entities). A
   * period without one is read from the total's statistics; with no own total
   * either, the integration's counters are used. */
  session_entities?: PeriodicEntities;
  /** Own sensors for the energy figures, by period (like cost_entities). */
  energy_entities?: PeriodicEntities;
  /** Own sensors for the sauna time figures, by period (like cost_entities). */
  time_entities?: PeriodicEntities;
  /** The period the average-session items cover (default "total", the whole
   * range). One choice per card. */
  average_period?: AveragePeriod;
  /** Currency code or free text; unset or "auto" follows the source sensor's
   * unit, then Home Assistant's currency. */
  cost_currency?: string;
  /** Show the currency on cost values (default true). */
  show_cost_currency?: boolean;
  /** Decimals on cost values (default 0). */
  cost_decimals?: number;
  /** Count the heat-up in the shown pass lengths (last session and record).
   * Default on; off subtracts heat_up_time, never below zero, and marks the
   * value "~". */
  include_heat_up?: boolean;
}

/**
 * Normalized state the card renders, independent of which integration/model
 * produced it. Adapters map their entities into this shape.
 */
export interface SaunaState {
  integration: string;
  /** HA device-registry id — used for naming and more-info context. */
  deviceId: string;
  /** Device id passed to the integration's own services (e.g. `harvia_sauna`).
   * For Harvia this is the cloud id from the device identifiers, which differs
   * from `deviceId`; defaults to `deviceId` when there's no distinct one. */
  serviceDeviceId: string;
  /** e.g. "xenio" | "fenix" — when the adapter can tell. */
  model?: string;
  available: boolean;
  status: SaunaStatus;
  /** The sauna is off but still above the cooldown limit. Set by the card and
   * badge; `status` stays "off" so every control and rule keeps its meaning. */
  cooling?: boolean;
  /** The sauna was just turned off, but a signal still says it is running. Set
   * by the running latch; `powerOn` stays true until the heater confirms. */
  stopping?: boolean;
  /** Authoritative on/off for the session, derived from every reliable signal
   * (power switch ∨ climate mode ∨ heat_on ∨ real power draw). The single source
   * of truth all UI reads — a Harvia-app-started session leaves switch.power off
   * yet still reads on here. undefined when no signal is available ("unknown"). */
  powerOn?: boolean;
  /** Raw explicit on/off from the power switch (or climate mode when no switch
   * is mapped), before the running-signal override that folds in heat_on / draw
   * / ready. True means an explicit control is holding the session on; an
   * app-started session reads false here even while running. Used to scope the
   * hold-phase latch to the app-started case (a switch-controlled session has an
   * authoritative off and must not be latched). undefined when none is mapped. */
  switchPower?: boolean;
  /** A proposal for when `powerOn` last changed, from the signals that made
   * it: on, the earliest of the signals now on; off, the latest (the last one
   * to turn off ended the pass). It is only a proposal: the session tracker
   * checks it against the last sighting of the opposite state and falls back
   * to the time it saw the edge when it cannot be the edge's. Never later
   * than the reader's now. Absent when no signal is datable. */
  powerChangedAt?: number;
  /** Home Assistant's temperature unit for display. Every temperature below is
   * °C regardless; convert only when showing or sending. Defaults to °C. */
  tempUnit?: TempUnit;
  currentTemp?: number;
  targetTemp?: number;
  humidity?: number;
  remainingMinutes?: number;
  /** Minutes until ready. Prefers the integration's live `time_to_ready` sensor;
   * falls back to a local estimate derived from the temperature trend. */
  readyEtaMinutes?: number;
  /** Latched per-session "ready" flag from the integration (v2.7.0), when mapped. */
  ready?: boolean;
  /** Timestamp (ISO) the sauna is expected to be ready (v2.7.0). */
  readyAtIso?: string;
  power?: number;
  energy?: number;
  sessionsToday?: number;
  /** Sessions so far this ISO week (v2.8.0). */
  sessionsWeek?: number;
  /** Session counts from the records sensor's recorder statistics, folded in
   * by the session layer (see utils/sessions). A figure is present only when it
   * could be read, so a missing one hides rather than showing 0. */
  sessionStats?: Partial<Record<SessionStatKey, number>>;
  /** The resolved lifetime session total the items show: an own total, else
   * the integration's lifetime counter, else the statistics, else the records
   * sensor. */
  sessionsTotal?: number;
  /** Energy per period from the energy sensor's recorder statistics, folded in
   * by the energy layer (see utils/energy). Missing figures hide. */
  energyStats?: Partial<Record<EnergyStatKey, number>>;
  /** Sauna time per period, in hours, from the time layer (see utils/time). */
  timeStats?: Partial<Record<TimeStatKey, number>>;
  /** Average session figures, folded in by the average layer (see
   * utils/averages). */
  averages?: AverageSnapshot;
  /** The most recent session, folded in by the last-session layer (see
   * utils/last-session). */
  lastSession?: LastSessionSnapshot;
  /** How to write times and dates, folded in by the card and badge so items
   * without hass can format them. */
  timeDisplay?: TimeDisplay;
  /** How to write numbers, folded in the same way. */
  numberDisplay?: NumberDisplay;
  /** Energy used by the most recent session (kWh, v2.8.0). */
  lastSessionEnergy?: number;
  /** Lifetime session count and its hottest/longest records (v2.8.0). */
  recordsTotal?: number;
  recordMaxTemp?: number;
  recordDurationMin?: number;
  /** Cloud / push-connection status (v2.8.0). */
  cloudConnected?: boolean;
  tempTrend?: number;
  wifiRssi?: number;
  doorOpen?: boolean;
  heatingActive?: boolean;
  steamActive?: boolean;
  /** Target humidity setpoint (%). */
  targetHumidity?: number;
  /** Aroma intensity setpoint. */
  aromaLevel?: number;
  /** Configured session length (minutes). */
  sessionLength?: number;
  /** The heater's own warm-up estimate (minutes, heat_up_time). A static
   * device value, not a countdown; used only as an early forecast horizon. */
  heatUpMinutes?: number;
  /** The integration's learned estimate of minutes from now to the target
   * (estimated_heat_up_time). Counts down while heating; unused when off. */
  estimatedHeatUpMinutes?: number;
  /** A shown pass length had the heat-up taken off, so it is approximate and
   * drawn with a leading "~" (see withPassLengths). */
  passLengthApprox?: boolean;
  /** Previous session's duration (minutes). */
  lastSessionDuration?: number;
  /** Previous session's peak temperature (°C). */
  lastSessionMaxTemp?: number;
  /** Actual heater output (W). */
  heaterPowerActual?: number;
  /** Main / external / panel temperature probes (°C). */
  mainSensorTemp?: number;
  extSensorTemp?: number;
  panelTemp?: number;
  /** Raw status code(s) and active profile, as the integration reports them. */
  statusCodes?: string;
  activeProfile?: string;
  /** Lifetime relay/cycle counters. */
  heatOnCounter?: number;
  steamOnCounter?: number;
  ph1RelayCounter?: number;
  ph2RelayCounter?: number;
  ph3RelayCounter?: number;
  /** Lifetime totals (hours / sessions). */
  totalHours?: number;
  totalBathingHours?: number;
  totalSessions?: number;
  /** Diagnostic binary states. */
  remoteAllowed?: boolean;
  safetyRelay?: boolean;
  screenLock?: boolean;
  /** Climate presets (v2.8.0): selectable names and the active one. The "none"
   * pseudo-preset is filtered out — `activePreset` is undefined when none is set. */
  presetModes?: string[];
  activePreset?: string;
  /** Smart preheat (v2.8.0): the scheduled "ready by" time and the computed
   * heater start, both ISO, plus whether the heating model has calibrated. */
  nextSessionIso?: string;
  /** Whether the next-session entity answered: false when it is missing,
   * unavailable or hass is disconnected. `nextSessionIso` absent with this
   * true means there is no schedule (an unset datetime reads "unknown", and a
   * time that is only entered, not planned, is left out). */
  nextSessionKnown?: boolean;
  plannedStartIso?: string;
  /** The temperature the planned preheat heats to, °C. It is fixed when the
   * plan is made, so it can differ from `targetTemp`. */
  plannedTargetTemp?: number;
  preheatCalibrated?: boolean;
  /** On/off state of each switch, by logical key — the main `power` switch plus
   * the auxiliaries (light, fan, steamer, aroma, dehumidifier, auto_light, …). */
  switches?: Record<string, boolean>;
  /** Formatted cost readouts by cost key, for the cost items in the catalog.
   * Only figures with a readable source are present, so an item hides rather
   * than showing 0 when its sensor is missing or unavailable. */
  costs?: Partial<Record<CostKey, CostDisplay>>;
  /** Logical key → entity_id, for more-info, controls and rendering. */
  entities: Record<string, string>;
}

/** A detected device that an adapter can drive. */
export interface DetectedDevice {
  integration: string;
  deviceId: string;
  name: string;
}

/**
 * Contract every integration adapter implements. The registry is keyed by
 * integration (e.g. "harvia_sauna"); device models (Xenio/Fenix) are handled
 * inside the adapter, not as separate adapters.
 */
export interface SaunaAdapter {
  readonly id: string;
  readonly stubConfig: Partial<SaunaCardConfig>;
  /** Manual adapters are selected explicitly (config.integration), never
   * auto-detected — they map user-supplied entities, so detection can't find
   * them via a platform. The registry picks them past the detect gate. */
  readonly manual?: boolean;
  /** Devices this integration exposes in `hass` (empty if not installed). */
  detect(hass: Hass): DetectedDevice[];
  /** Map config → resolved entity ids (logical key → entity_id). */
  resolveEntityIds(hass: Hass, config: SaunaCardConfig): Record<string, string>;
  /** Read normalized state, or null when no device can be resolved. */
  readState(hass: Hass, config: SaunaCardConfig): SaunaState | null;
}
