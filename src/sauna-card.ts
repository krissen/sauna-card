import {
  LitElement,
  html,
  svg,
  css,
  nothing,
  type TemplateResult,
  type SVGTemplateResult,
  type PropertyValues,
} from "lit";
import { property, state } from "lit/decorators.js";
import { html as staticHtml, literal } from "lit/static-html.js";
import type {
  FormatLang,
  Hass,
  SaunaCardConfig,
  SaunaState,
  SaunaStatus,
  SaunaLayout,
  ControlsMode,
  RemoteOffAction,
  TempUnit,
  CostKey,
  EnergyStatKey,
  TimeStatKey,
  AverageKey,
  LastSessionField,
  TimeDisplay,
  NumberDisplay,
  CustomTile,
  EmptyFallback,
  EmptyMode,
  TileEntry,
  MonthTablePeriod,
} from "./types";
import {
  graphPhase,
  cooldownAnchorOnStop,
  isCooldownExpired,
  isCooling,
  passEndedAt,
  DEFAULT_COOLDOWN_TARGET,
  COOLDOWN_SAMPLE_INTERVAL_MS,
  COOLDOWN_MAX_MS,
  type TempSample,
  type CooldownAnchor,
} from "./graph-phase";
import { CoolingLatch } from "./cooling-latch";
import { fetchHistory, fetchLastSession } from "./utils/history";
import { PassHistory } from "./utils/pass-history";
import { FetchGate } from "./utils/fetch-gate";
import { withPassLengths } from "./utils/duration";
import { forecastReadyAt, SessionStartTracker } from "./utils/ready-time";
import { fromCelsius, hassTempUnit, toCelsius } from "./utils/temperature";
import { CostsController, costKeyOfItem, withCosts } from "./utils/costs";
import {
  DEFAULT_MONTH_TABLE_MONTHS,
  DEFAULT_MONTH_TABLE_WEEKS,
  MONTH_COLUMNS,
  monthTableColumns,
  MonthTableController,
  formatMonthValue,
  monthCostOptions,
  monthSources,
  type MonthColumnKey,
} from "./utils/month-table";
import { validTimeZone, zonedTimeToUtc } from "./utils/time-zone";
import {
  entityDisplayName,
  entityIcon,
  formatEntityState,
  emptyModeFor,
  fallbackFor,
  iconTemplate,
  isCatalogTile,
  tileEntry,
  tileItemKey,
  validateTileEntry,
  visibleEntityState,
} from "./utils/tile-entries";
import {
  sessionFigures,
  sessionFigureOfItem,
  withSessions,
  type SessionFigureKey,
} from "./utils/sessions";
import {
  energyFigures,
  energyStatKeyOfItem,
  withEnergyStats,
} from "./utils/energy";
import { timeFigures, timeStatKeyOfItem, withTimeStats } from "./utils/time";
import { AverageController, averageKeyOfItem } from "./utils/averages";
import {
  LastSessionController,
  lastSessionFieldOfItem,
} from "./utils/last-session";
import { PeriodStatsController } from "./utils/statistics";
import {
  formatClock,
  formatLang,
  formatLocale,
  formatSessionDate,
  formatSessionTime,
  timeDisplay,
} from "./utils/datetime";
import { formatNumber, numberDisplay } from "./utils/number-format";
import { pickIntegration } from "./adapter-registry";
import {
  STATUS_ICON,
  STATUS_KEY,
  displayStatus,
  BADGE_ITEMS,
  isBadgeItemKey,
  type BadgeItemKey,
} from "./status";
import { detectLang, t } from "./i18n";
import {
  toggleSwitch,
  setTargetTemperature,
  setActive,
  setPresetMode,
  scheduleReadyAt,
  cancelPreheat,
  updateEntity,
  MIN_TEMP,
  MAX_TEMP,
} from "./controls";
import { fireMoreInfo } from "./utils/more-info";
import {
  RunningLatch,
  SESSION_STOPPED_EVENT,
  sessionKey,
  type SessionStoppedDetail,
} from "./running-latch";
import { logVersionBanner, dlog } from "./log";

const TEMP_STEP = 5;
// Stepper step in °C when Home Assistant displays °F: 3 °C ≈ 5 °F, so one click
// moves the shown value by about five degrees there too.
const TEMP_STEP_F = 3;

// Cap on heat-up graph points. The buffer is never pruned by time during a
// pass (a long pass keeps its start); over the cap it is thinned instead.
const MAX_HEATUP_POINTS = 600;
// The recorder's shutoff row and the anchor's startedAt may differ by the
// update lag between the real switch-off and the card seeing it.
const START_LOOKUP_MATCH_MS = 5 * 60000;
// Retry gap after a failed start lookup (never once per update).
const START_LOOKUP_RETRY_MS = 10 * 60000;

/**
 * True once the device's reported target has caught up with the stepper's
 * optimistic value. Both are °C, but a °F thermostat echoes a converted value
 * with rounding noise, so compare whole degrees.
 */
export function pendingTargetSettled(
  pending: number | undefined,
  targetTemp: number | undefined,
): boolean {
  return (
    pending !== undefined &&
    targetTemp !== undefined &&
    Math.round(targetTemp) === pending
  );
}

// Tag literals for the more-info readout wrapper (static-html needs a `literal`
// to vary the element; div for block readouts, span/b for inline ones).
const MI_TAG = {
  div: literal`div`,
  span: literal`span`,
  b: literal`b`,
} as const;

// HA states that mean "no usable value" — mirrors the adapter's handling.
const UNAVAILABLE_STATES = new Set(["unavailable", "unknown", "none", ""]);

// How long a preheat request waits for the entity to confirm it before the
// card warns that it was not confirmed.
const PREHEAT_WAIT_MS = 30_000;

// A pass end this much later than an open cooldown window's start belongs to a
// later pass: the signals that date one shutdown land within minutes.
const STALE_ANCHOR_MS = 15 * 60_000;

/** What an empty row shows: another item, a dash, or nothing. */
type EmptyOutcome =
  | { kind: "alternative"; key: BadgeItemKey }
  | { kind: "dash" }
  | { kind: "hide" };

function entityUnavailable(state: string | undefined): boolean {
  return state === undefined || UNAVAILABLE_STATES.has(state);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const LAYOUTS: SaunaLayout[] = [
  "status-dashboard",
  "thermostat-hero",
  "compact",
];

const CONTROLS_MODES: ControlsMode[] = ["none", "power", "power+temp"];

const REMOTE_OFF_ACTIONS: RemoteOffAction[] = [
  "none",
  "disable_start",
  "lock",
  "hide_controls",
  "compact",
  "compact_locked",
];

// The status pill's icon when a remote-off action blocks the card.
const LOCK_ICON = "mdi:lock";

// The compact slots shown when the user hasn't customized them.
export const DEFAULT_COMPACT_SLOTS = {
  left: "status",
  mid: "name",
  right: "current_temp",
} as const;

// The status-dashboard tiles shown when the user hasn't customized them.
// cost_month is hidden until a cost sensor is configured, like any item
// without a datum.
export const DEFAULT_DASHBOARD_TILES: BadgeItemKey[] = [
  "humidity",
  "power",
  "energy",
  "remaining",
  "door",
  "sessions_week",
  "cost_month",
];

// Read-only control chips shown in I5. Interactivity (callService) lands in I6.
export const CONTROLS: Array<{ key: string; icon: string; labelKey: string }> =
  [
    { key: "power", icon: "mdi:power", labelKey: "control.power" },
    { key: "light", icon: "mdi:lightbulb", labelKey: "control.light" },
    { key: "fan", icon: "mdi:fan", labelKey: "control.fan" },
    { key: "steamer", icon: "mdi:pot-steam", labelKey: "control.steamer" },
  ];

// After a start, the integration optimistically flips power on, then the device
// reverts to off if the device refuses (some models do with the door open). We
// wait this long before concluding a start was blocked, so the optimistic
// on→off "blink" has settled.
// Observed door/state latency is ~3 s; 5 s leaves margin against a slow but
// genuine start being misreported as failed.
const START_GRACE_MS = 5000;

// Ready-ETA rate is computed over this recent sub-window of the sample buffer,
// not the whole buffer: the heat curve is fast-early/slow-late, so a recent
// slope tracks the true remaining time near target instead of skewing optimistic.
const ETA_RATE_WINDOW_MS = 8 * 60000;

export class SaunaCard extends LitElement {
  @property({ attribute: false }) hass?: Hass;

  @state() private _config: SaunaCardConfig = { type: "custom:sauna-card" };

  // Optimistic target while the device catches up (it may echo slowly, or not
  // at all in some setups), so rapid stepper clicks accumulate correctly.
  @state() private _pendingTarget?: number;

  // i18n key of a "start didn't take" notice, surfaced when a start attempt
  // hasn't put the sauna into a running state after START_GRACE_MS. Cleared on a
  // new action or once the sauna actually runs.
  @state() private _startFailed?: string;
  private _startTimer?: number;

  // Observed (time, temperature) samples during the current heat-up, used to
  // derive a live ready-ETA when the integration's temp_trend sensor is absent
  // (it's disabled by default). Reset when heating stops or the target changes.
  private _tempSamples: Array<{ t: number; temp: number }> = [];
  private _trendCtx?: string;
  // Last known target for the trend context: a temporarily missing target is
  // no information, a changed one is a new context.
  private _trendTarget?: number;

  // ---- temperature graph (heatup / cooldown) ----
  // Separate from _tempSamples above: that buffer is coupled to _localEta's
  // reset semantics and capped at ~20 min. Each graph curve belongs to one
  // pass and is owned by a PassHistory keyed on the pass identity; the
  // sampling rule lives in the module.
  private _heatup = new PassHistory({
    maxPoints: MAX_HEATUP_POINTS,
    onChange: true,
    minGapMs: 60000,
  });
  private _cooldown = new PassHistory({
    onChange: false,
    minGapMs: COOLDOWN_SAMPLE_INTERVAL_MS,
    windowMs: COOLDOWN_MAX_MS,
  });
  // Last graph phase, so debug logging fires only on a phase change (not every update).
  private _prevGraphPhase?: "heatup" | "cooldown" | null;
  // Open cooldown window, if any (set on shutdown after a session).
  private _cooldownAnchor?: CooldownAnchor;
  // Once a pass has shown Off it stays Off (a warming room must not bring
  // Cooling down back), and the recorder does not rebuild its window.
  private _coolingLatch = new CoolingLatch();
  // Temperature the current/last session started from (≈ room temp), captured at
  // the off/idle → heating transition and reused as the cooldown baseline.
  private _sessionStartTemp?: number;
  // When the current session powered on (epoch ms) — the start of the recorder
  // window used to backfill the heatup curve (Stage B). Found live from an
  // off → powered edge, or from the running entity's history after a reload.
  private _sessionStart = new SessionStartTracker(() => {
    // A recovered start changes the graph's window: rerun the driver now, not
    // on the next hass update.
    this._trackGraph(this._runningLatch.apply(this._rawState()));
    this.requestUpdate();
  });
  // Previous status, for edge detection in _trackGraph.
  private _prevStatus?: SaunaStatus;
  // Identity of the shown device and pass source (see _deviceKey). A change
  // (the card really re-pointed) resets the recovered session start and
  // buffers; a temporarily missing entity never changes it. Kept out of
  // _resetDeviceState so a reset can never make every later update look new.
  private _prevDeviceKey?: string;
  // A re-attachment must restart the pass state even when hass and the config
  // are the same objects (no property change would otherwise trigger it).
  private _reconnected = false;
  // The off-episode a cooldown reconstruction was tried for: the switch and
  // its last change, so a new off transition is a new episode even when the
  // tab slept through it (and the old boolean would have said "already tried").
  private _cooldownReconstructFor?: string;
  /** When the cooldown reconstruction may try again: a failed lookup is
   * retried after five minutes, an empty one is final. */
  private _reconstructGate = new FetchGate(5 * 60_000);
  // The anchor's start lookup: at most one per anchor. An empty answer is
  // final; a failed one is retried sparsely, never on every update.
  private _startLookup?: {
    anchor: number;
    at: number;
    state: "pending" | "done" | "failed";
  };

  // Hold-phase running latch: bridges the quiet PID gaps of an app-started
  // session (every raw on/off signal drops out between pulses) so the card
  // doesn't blip to off mid-session. Advanced once per hass update from the raw
  // state in willUpdate; applied (read-only) in _state(). The wake callback
  // re-renders (and re-advances the graph) at the grace expiry even if no hass
  // update lands.
  private _runningLatch = new RunningLatch(() => this._reflectLatchRelease());

  // Cost readouts: reads the chosen sensors and, for periods without their own
  // sensor, the total's recorder statistics. Disposed on disconnect and made
  // anew on reconnect (Home Assistant reuses the element instance when a
  // dashboard is edited or the card moves).
  private _costs = this._newCostsController();

  private _newCostsController(): CostsController {
    return new CostsController(() => this.requestUpdate());
  }

  // Month table: one statistics series for all its columns. Disposed on
  // disconnect and made anew on reconnect, like the cost controller.
  private _monthTable = this._newMonthTableController();

  private _newMonthTableController(): MonthTableController {
    return new MonthTableController(() => this.requestUpdate());
  }

  // Whether the month table is shown as the month list instead of the table:
  // decided by measuring the rendered table, not by a fixed width.
  @state() private _monthNarrow = false;
  private _monthResize?: ResizeObserver;
  private _observedMonth?: HTMLElement;
  private _monthLastWidth?: number;
  private _monthSig?: string;

  // Statistics-backed figures, one controller per catalog family so their slot
  // keys stay apart: session counts (records sensor) and energy per period
  // (energy sensor). Disposed and remade with the cost controller.
  private _sessions = this._newStatsController<SessionFigureKey>();
  private _energy = this._newStatsController<EnergyStatKey>();
  private _time = this._newStatsController<TimeStatKey>();

  // Averages and the most recent session, each with its own controller.
  private _averages = new AverageController(() => this.requestUpdate());
  private _last = new LastSessionController(() => this.requestUpdate());

  private _newStatsController<K extends string>(): PeriodStatsController<K> {
    return new PeriodStatsController<K>(() => this.requestUpdate());
  }

  // Set once the version banner has been printed, so re-renders don't spam it.
  private _versionLogged = false;

  static getStubConfig(): Record<string, unknown> {
    return {};
  }

  static getConfigElement(): HTMLElement {
    return document.createElement("sauna-card-editor");
  }

  setConfig(config: unknown): void {
    if (!isPlainObject(config)) {
      throw new Error("Invalid configuration");
    }
    for (const key of [
      "type",
      "name",
      "integration",
      "device_id",
      "language",
      "locale",
    ]) {
      if (config[key] !== undefined && typeof config[key] !== "string") {
        throw new Error(`sauna-card: "${key}" must be a string`);
      }
    }
    if (
      config.layout !== undefined &&
      !LAYOUTS.includes(config.layout as SaunaLayout)
    ) {
      throw new Error(`sauna-card: invalid layout "${String(config.layout)}"`);
    }
    for (const key of ["dashboard_tiles", "hero_items"]) {
      const list = config[key];
      if (list === undefined) continue;
      if (!Array.isArray(list)) {
        throw new Error(`sauna-card: "${key}" must be an array`);
      }
      list.forEach((entry, i) => {
        // A null row has always meant "empty" and is skipped.
        if (entry === null || entry === undefined) return;
        validateTileEntry(entry, `${key}[${i}]`, "sauna-card");
      });
    }
    if (config.compact_slots !== undefined) {
      if (!isPlainObject(config.compact_slots)) {
        throw new Error(`sauna-card: "compact_slots" must be an object`);
      }
      for (const [pos, entry] of Object.entries(config.compact_slots)) {
        if (entry === null || entry === undefined) continue;
        validateTileEntry(entry, `compact_slots.${pos}`, "sauna-card");
      }
    }
    if (config.entity_map !== undefined && !isPlainObject(config.entity_map)) {
      throw new Error(`sauna-card: "entity_map" must be an object`);
    }
    if (
      config.controls !== undefined &&
      !CONTROLS_MODES.includes(config.controls as ControlsMode)
    ) {
      throw new Error(
        `sauna-card: invalid controls "${String(config.controls)}"`,
      );
    }
    if (
      config.remote_off_action !== undefined &&
      !REMOTE_OFF_ACTIONS.includes(config.remote_off_action as RemoteOffAction)
    ) {
      throw new Error(
        `sauna-card: invalid remote_off_action "${String(
          config.remote_off_action,
        )}"`,
      );
    }
    for (const key of [
      "show_main",
      "show_status",
      "show_title",
      "show_heatup_graph",
      "show_cooldown_graph",
      "cooldown_include_heatup",
      "include_heat_up",
      "tap_more_info",
      "show_version",
      "debug",
    ]) {
      if (config[key] !== undefined && typeof config[key] !== "boolean") {
        throw new Error(`sauna-card: "${key}" must be a boolean`);
      }
    }
    if (
      config.cooldown_target_temp !== undefined &&
      (typeof config.cooldown_target_temp !== "number" ||
        !Number.isFinite(config.cooldown_target_temp))
    ) {
      throw new Error('sauna-card: "cooldown_target_temp" must be a number');
    }
    for (const key of [
      "cost_entities",
      "session_entities",
      "energy_entities",
      "time_entities",
    ]) {
      const map = config[key];
      if (map !== undefined && !isPlainObject(map)) {
        throw new Error(`sauna-card: "${key}" must be an object`);
      }
      if (isPlainObject(map)) {
        for (const [k, v] of Object.entries(map)) {
          if (typeof v !== "string") {
            throw new Error(`sauna-card: "${key}.${k}" must be a string`);
          }
        }
      }
    }
    for (const key of [
      "show_start_cost",
      "show_cost_currency",
      "show_tile_icons",
    ]) {
      if (config[key] !== undefined && typeof config[key] !== "boolean") {
        throw new Error(`sauna-card: "${key}" must be a boolean`);
      }
    }
    if (
      config.cost_currency !== undefined &&
      typeof config.cost_currency !== "string"
    ) {
      throw new Error('sauna-card: "cost_currency" must be a string');
    }
    const decimals = config.cost_decimals;
    if (
      decimals !== undefined &&
      (typeof decimals !== "number" ||
        !Number.isInteger(decimals) ||
        decimals < 0 ||
        decimals > 10)
    ) {
      throw new Error('sauna-card: "cost_decimals" must be an integer 0–10');
    }
    if (config.table !== undefined && typeof config.table !== "boolean") {
      throw new Error('sauna-card: "table" must be a boolean');
    }
    if (
      config.table_period !== undefined &&
      config.table_period !== "month" &&
      config.table_period !== "week"
    ) {
      throw new Error('sauna-card: "table_period" must be "month" or "week"');
    }
    const tableLength = config.table_length;
    const maxLength = config.table_period === "week" ? 52 : 36;
    if (
      tableLength !== undefined &&
      (typeof tableLength !== "number" ||
        !Number.isInteger(tableLength) ||
        tableLength < 1 ||
        tableLength > maxLength)
    ) {
      throw new Error(
        `sauna-card: "table_length" must be an integer 1-${maxLength} for the chosen period`,
      );
    }
    if (config.buttons !== undefined) {
      if (!Array.isArray(config.buttons)) {
        throw new Error('sauna-card: "buttons" must be an array');
      }
      for (const b of config.buttons) {
        if (!CONTROLS.some((c) => c.key === b)) {
          throw new Error(`sauna-card: invalid buttons entry "${String(b)}"`);
        }
      }
    }
    if (config.table_columns !== undefined) {
      if (!Array.isArray(config.table_columns)) {
        throw new Error('sauna-card: "table_columns" must be an array');
      }
      for (const c of config.table_columns) {
        if (!(MONTH_COLUMNS as readonly unknown[]).includes(c)) {
          throw new Error(
            `sauna-card: invalid table_columns entry "${String(c)}"`,
          );
        }
      }
    }
    this._config = config as unknown as SaunaCardConfig;
    // Another sauna or config: a late answer for the old request must not
    // touch the new display.
    this._preheatSeq++;
    this._clearPreheatPending();
    this._preheatError = undefined;
    // Log the version banner once per instance, unless explicitly opted out.
    // Absent flag ⇒ on, so existing configs keep logging.
    if (!this._versionLogged && this._config.show_version !== false) {
      logVersionBanner("Sauna Card");
      this._versionLogged = true;
    }
  }

  /** Layout for size hints — honours a compact remote-off override so the card
   * doesn't reserve the configured layout's height while rendering compact. */
  private _sizingLayout(): SaunaLayout {
    const s = this.hass ? this._state() : null;
    return s ? this._effectiveLayout(s) : this._layout;
  }

  getCardSize(): number {
    if (this._sizingLayout() === "compact") {
      return this._controls === "none" ? 2 : 3;
    }
    return this._showMain ? 5 : this._tileRows();
  }

  getGridOptions(): Record<string, number | string> {
    // "auto": the section view makes the card as high as its content, so it
    // never clips the card or overlaps the one below. A fixed row count can't
    // know the rendered height (tiles wrap, the main area varies), so no
    // layout or controls branch belongs here.
    return { rows: "auto", columns: 12, min_columns: 6 };
  }

  /** Grid rows for getCardSize (the masonry view) on a card without its main
   * area: the header plus one row per three tiles. Counts the configured list
   * for the layout (the dashboard has defaults, the hero list starts empty),
   * not only the tiles that render. */
  private _tileRows(): number {
    const count =
      this._layout === "thermostat-hero"
        ? (this._config.hero_items ?? []).length
        : (this._config.dashboard_tiles ?? DEFAULT_DASHBOARD_TILES).length;
    return 2 + Math.ceil(count / 3);
  }

  private get _layout(): SaunaLayout {
    return this._config.layout ?? "status-dashboard";
  }

  private get _controls(): ControlsMode {
    return this._config.controls ?? "power+temp";
  }

  /** Whether the main area is shown. Only the dashboard and hero layouts have
   * one; compact renders none regardless and is unaffected. */
  private get _showMain(): boolean {
    return this._config.show_main !== false;
  }

  /** Whether the header status badge is shown. Compact has no header badge
   * (its status is a slot), so this only affects the dashboard and hero. */
  private get _showStatus(): boolean {
    return this._config.show_status !== false;
  }

  /** Whether the header shows the name; the same layouts as `_showStatus`. */
  private get _showTitle(): boolean {
    return this._config.show_title !== false;
  }

  private get _showPresets(): boolean {
    return this._config.show_presets !== false;
  }

  private get _showPreheat(): boolean {
    return this._config.show_preheat === true;
  }

  private get _debug(): boolean {
    return this._config.debug === true;
  }

  private get _remoteAction(): RemoteOffAction {
    // Default: disable the start button when the remote-allowed entity is off.
    // This only engages when such an entity exists and reads off, so it's a safe
    // default; set "none" to opt out entirely.
    return this._config.remote_off_action ?? "disable_start";
  }

  /**
   * True when a remote-off action should engage: the option is set, a start is
   * what's blocked (the sauna is off — stopping a running sauna is never
   * blocked), and remote start is actually disallowed. The latter is true when
   * the mapped "remote control allowed" entity reads off OR the door is open —
   * many heaters refuse to start with the door open, so it gets the
   * same treatment (lock pill, dimmed/locked/hidden controls) as a remote block.
   */
  private _remoteBlocked(s: SaunaState): boolean {
    return (
      this._remoteAction !== "none" &&
      !this._powerOn(s) &&
      (s.remoteAllowed === false || s.doorOpen === true)
    );
  }

  /** Controls are removed entirely (display-only) while blocked. */
  private _controlsHidden(s: SaunaState): boolean {
    return this._remoteAction === "hide_controls" && this._remoteBlocked(s);
  }

  /** Stepper + chips are disabled (greyed) while blocked. */
  private _controlsLocked(s: SaunaState): boolean {
    const a = this._remoteAction;
    return (a === "lock" || a === "compact_locked") && this._remoteBlocked(s);
  }

  /** Configured layout, overridden to compact while a compact action blocks. A
   * card without its main area has no controls to lock, so it keeps its
   * layout. */
  private _effectiveLayout(s: SaunaState): SaunaLayout {
    const a = this._remoteAction;
    if (
      this._showMain &&
      (a === "compact" || a === "compact_locked") &&
      this._remoteBlocked(s)
    ) {
      return "compact";
    }
    return this._layout;
  }

  /** Control chips, unless controls are off or hidden by a remote-off action. */
  private _chips(s: SaunaState): TemplateResult | typeof nothing {
    return this._controls === "none" || this._controlsHidden(s)
      ? nothing
      : this._controlChips(s);
  }

  /** Start/stop CTA, unless controls are off or hidden by a remote-off action. */
  private _ctaIf(s: SaunaState): TemplateResult | typeof nothing {
    return this._controls === "none" || this._controlsHidden(s)
      ? nothing
      : this._cta(s);
  }

  /** Preset chips, when enabled, controls are on, and the thermostat exposes
   * presets. Hidden by a hide_controls remote-off action like the other controls. */
  private _presetChipsIf(s: SaunaState): TemplateResult | typeof nothing {
    return this._controls === "none" ||
      this._controlsHidden(s) ||
      !this._showPresets ||
      !s.presetModes?.length
      ? nothing
      : this._presetChips(s);
  }

  /** Smart-preheat control, only when explicitly enabled and the integration
   * exposes the schedule entity. Hidden by a hide_controls remote-off action. */
  private _preheatIf(s: SaunaState): TemplateResult | typeof nothing {
    return this._controls === "none" ||
      this._controlsHidden(s) ||
      !this._showPreheat ||
      s.entities.nextSession === undefined
      ? nothing
      : this._preheat(s);
  }

  /** Temperature control: the stepper when enabled, else a static target. A
   * hide-controls remote action falls back to the static value. */
  private _targetControl(s: SaunaState): TemplateResult {
    return this._controls === "power+temp" && !this._controlsHidden(s)
      ? this._tempStepper(s)
      : this._staticTarget(s, "tval");
  }

  /** A read-only target-temperature value that opens the thermostat more-info. */
  private _staticTarget(s: SaunaState, className: string): TemplateResult {
    return this._readout(
      MI_TAG.b,
      className,
      this._miId(s, "thermostat"),
      this._t("label.target_temperature"),
      html`${this._temp(this._effectiveTarget(s))}`,
    );
  }

  private get _lang(): string {
    return detectLang(this.hass, this._config.language);
  }

  /** What times, dates and numbers are written with. */
  private get _formatLang(): FormatLang {
    return formatLang(this._config.locale, this._lang);
  }

  // Raw derived state, straight from the adapter (no hold-phase latch). Used to
  // advance the latch; everything else reads the latched _state() below.
  private _rawState(): SaunaState | null {
    if (!this.hass) return null;
    const adapter = pickIntegration(this.hass, this._config.integration);
    if (!adapter) {
      dlog(this._debug, "no adapter for integration", this._config.integration);
      return null;
    }
    const state = adapter.readState(this.hass, this._config);
    dlog(this._debug, `state via ${adapter.id}`, state);
    return state;
  }

  // The state all rendering and tracking reads: raw state corrected by the
  // hold-phase latch (read-only, so it's safe to call many times per update),
  // with the cost, session, energy, time, average and last-session readouts
  // folded in for their items.
  private _state(): SaunaState | null {
    const s = this._runningLatch.apply(this._rawState());
    if (!s) return s;
    const base = withTimeStats(
      withEnergyStats(
        withSessions(
          withCosts(s, this._costs.snapshot),
          this._sessions.snapshot,
          this._config.session_entities,
        ),
        this._energy.snapshot,
        this._config.energy_entities,
      ),
      this._time.snapshot,
    );
    return {
      ...base,
      cooling: this._coolingLatch.closed(s, this._passEnd(s))
        ? false
        : this._rawCooling(s, Date.now()),
      averages: this._averages.snapshot,
      lastSession: this._last.snapshot,
      timeDisplay: this._timeDisplay,
      numberDisplay: this._numberDisplay,
    };
  }

  // Arrow field so it stays bound when passed as a callback (e.g. to a catalog
  // item's value(s, tr)); a plain method would lose `this` and read _lang of
  // undefined.
  private _t = (key: string, vars?: Record<string, string | number>): string =>
    t(key, this._lang, vars);

  private _tempUnit(): TempUnit {
    return hassTempUnit(this.hass);
  }

  /** When the current pass ended: what the power signals date, or what this
   * card saw end, whichever is later. */
  private _passEnd(s: SaunaState): number | undefined {
    return passEndedAt(s.powerChangedAt, this._sessionStart.seenOffAt);
  }

  /** The cooling rule before the latch. */
  private _rawCooling(s: SaunaState, now: number): boolean {
    return isCooling(
      s.status,
      s.currentTemp,
      this._cooldownTargetC(),
      this._cooldownAnchor,
      this._passEnd(s),
      now,
    );
  }

  /** cooldown_target_temp is configured in Home Assistant's unit; the cooldown
   * anchor and its comparisons are °C. */
  private _cooldownTargetC(): number | undefined {
    const v = this._config.cooldown_target_temp;
    return v === undefined ? undefined : toCelsius(v, this._tempUnit());
  }

  /** A temperature for display, in Home Assistant's unit. */
  private _temp(value: number | undefined): string {
    return value === undefined
      ? "—"
      : `${formatNumber(
          Math.round(fromCelsius(value, this._tempUnit())),
          this._numberDisplay,
        )}°`;
  }

  /** The number display: the user's number format and the card's language. */
  private get _numberDisplay(): NumberDisplay {
    return numberDisplay(this.hass, this._formatLang);
  }

  /** Whole degrees for the graph's aria text, in Home Assistant's unit. */
  private _roundTemp(value: number): number {
    return Math.round(fromCelsius(value, this._tempUnit()));
  }

  // Big hero temperature: the unit letter is only shown when a value exists, so
  // a missing reading renders as just "—" rather than "—C".
  private _heroTemp(value: number | undefined): TemplateResult {
    if (value === undefined) return html`—`;
    const unit = this._tempUnit();
    const shown = formatNumber(
      Math.round(fromCelsius(value, unit)),
      this._numberDisplay,
    );
    const letter = unit === "°F" ? "F" : "C";
    return html`${shown}°<span>${letter}</span>`;
  }

  /** The big current-temperature readout, opening the temperature sensor. */
  private _curBlock(s: SaunaState): TemplateResult {
    return this._readout(
      MI_TAG.div,
      "cur",
      this._miId(s, "currentTemperature"),
      this._t("label.temperature"),
      this._heroTemp(s.currentTemp),
    );
  }

  // ---- more-info readouts ----

  /** Whether read-only displays open HA's more-info dialog (default on). */
  private get _moreInfo(): boolean {
    return this._config.tap_more_info !== false;
  }

  /**
   * The entity id a readout should open, or undefined when more-info is off or
   * the entity is absent — in which case the readout stays non-interactive.
   */
  private _miId(s: SaunaState, entityKey?: string): string | undefined {
    if (!this._moreInfo || !entityKey) return undefined;
    return s.entities[entityKey];
  }

  // Keyboard activation for a readout: Enter/Space mirror a click (which fires
  // more-info). Shared so the open logic lives only on @click.
  private _miKeydown = (ev: KeyboardEvent): void => {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    ev.preventDefault();
    (ev.currentTarget as HTMLElement).click();
  };

  /**
   * Wrap a readout so it opens more-info when an entity resolves; otherwise the
   * plain element. `tag` varies the wrapper (block vs inline) without breaking
   * layout, so existing CSS (grid tiles, inline slots) is preserved.
   */
  private _readout(
    tag: (typeof MI_TAG)[keyof typeof MI_TAG],
    className: string,
    entityId: string | undefined,
    label: string,
    inner: TemplateResult,
  ): TemplateResult {
    if (!entityId) {
      return staticHtml`<${tag} class=${className}>${inner}</${tag}>`;
    }
    const name = this._t("a11y.more_info", { name: label });
    return staticHtml`<${tag}
      class="${className} mi"
      role="button"
      tabindex="0"
      aria-haspopup="dialog"
      aria-label=${name}
      title=${name}
      @click=${() => fireMoreInfo(this, entityId)}
      @keydown=${this._miKeydown}
    >${inner}</${tag}>`;
  }

  // ---- control handlers (I6) ----

  private _toggle(s: SaunaState, key: string): void {
    const id = s.entities[key];
    if (id && this.hass) toggleSwitch(this.hass, id, this._debug);
  }

  private _setPreset(s: SaunaState, preset: string): void {
    if (this.hass) setPresetMode(this.hass, s, preset, this._debug);
  }

  @state() private _preheatDraft = "";
  /** The preheat request in flight, shown until the entity state confirms it
   * or the bounded timeout runs out. */
  @state() private _preheatPending?: "schedule" | "cancel";
  /** The ready-at a pending request asked for, to match the entity against. */
  private _preheatRequested?: string;
  @state() private _preheatError?: string;
  /** The request whose result is still awaited. Kept after the bounded wait
   * runs out, so a late confirmation of the same request can clear its
   * warning; an unrelated state change never matches it. */
  private _preheatAwaiting?: {
    action: "schedule" | "cancel";
    requested?: string;
  };
  /** Bumped per request and per config change; a late answer for an earlier
   * request or another sauna is ignored. */
  private _preheatSeq = 0;
  private _preheatTimer?: number;

  private _onPreheatInput(ev: Event): void {
    const input = ev.target as HTMLInputElement;
    input.setCustomValidity("");
    // A partially edited field (e.g. a cleared segment) reports an empty
    // value; do not clobber the draft with it, or the next re-render
    // would clear the whole selection.
    if (input.value !== "") this._preheatDraft = input.value;
  }

  private async _onSchedulePreheat(s: SaunaState, ev: Event): Promise<void> {
    ev.preventDefault();
    if (
      !this.hass ||
      this._controlsLocked(s) ||
      this._preheatPending !== undefined ||
      // A schedule (a time ahead), or a reading that cannot tell: never
      // assume "nothing scheduled" from an unavailable or missing entity.
      this._scheduledAt(s) !== undefined ||
      s.nextSessionKnown !== true
    )
      return;

    const form = ev.currentTarget as HTMLFormElement;
    const input = form.querySelector<HTMLInputElement>(
      'input[type="datetime-local"]',
    );
    if (!input) return;
    input.setCustomValidity("");
    if (!input.reportValidity()) return;

    // Only an explicit submission may dispatch a schedule. Convert the local
    // selection to an unambiguous timestamp and revalidate at submission time.
    const d = new Date(input.value);
    if (Number.isNaN(d.getTime()) || d.getTime() <= Date.now()) {
      input.setCustomValidity(this._t("preheat.invalid"));
      input.reportValidity();
      return;
    }

    this._beginPreheat("schedule", d.toISOString());
    const seq = this._preheatSeq;
    const scheduled = await scheduleReadyAt(
      this.hass,
      s,
      { ready_at: d.toISOString() },
      this._debug,
    );
    if (seq !== this._preheatSeq) return; // another request or sauna took over
    if (!scheduled) {
      this._clearPreheatPending();
      this._preheatError = this._t("warn.preheat_failed");
      return;
    }
    // On success stay pending: the entity state, or the timeout, settles it.
    // The draft stays in the disabled field meanwhile, so what waits is the
    // time that was asked for, not a confirmed schedule.
    //
    // The integration does not push the changed next-session datetime, so ask
    // Home Assistant to refresh it now. A failed refresh changes nothing: no
    // error, and the wait goes on.
    if (s.entities.nextSession)
      void updateEntity(this.hass, s.entities.nextSession, this._debug);
  }

  private async _onCancelPreheat(s: SaunaState): Promise<void> {
    if (
      !this.hass ||
      this._controlsLocked(s) ||
      this._preheatPending !== undefined
    )
      return;
    this._beginPreheat("cancel");
    const seq = this._preheatSeq;
    const cancelled = await cancelPreheat(this.hass, s, this._debug);
    if (seq !== this._preheatSeq) return;
    if (!cancelled) {
      this._clearPreheatPending();
      this._preheatError = this._t("warn.preheat_cancel_failed");
      return;
    }
    // Same refresh as a schedule: the entity is not pushed after the cancel,
    // and a failed refresh changes nothing.
    if (s.entities.nextSession)
      void updateEntity(this.hass, s.entities.nextSession, this._debug);
  }

  /** Mark a preheat request as sent, and wait for it in a bounded way. */
  private _beginPreheat(
    action: "schedule" | "cancel",
    requested?: string,
  ): void {
    this._preheatSeq++;
    this._preheatError = undefined;
    this._preheatPending = action;
    this._preheatRequested = requested;
    this._preheatAwaiting = { action, requested };
    if (this._preheatTimer !== undefined) {
      window.clearTimeout(this._preheatTimer);
    }
    this._preheatTimer = window.setTimeout(() => {
      this._preheatTimer = undefined;
      if (this._preheatPending === undefined) return;
      this._preheatPending = undefined;
      this._preheatRequested = undefined;
      // The request stays awaited: a late confirmation of it still clears
      // this warning, while an unrelated state change never does.
      this._preheatError = this._t("warn.preheat_unconfirmed");
    }, PREHEAT_WAIT_MS);
  }

  private _clearPreheatPending(): void {
    if (this._preheatTimer !== undefined) {
      window.clearTimeout(this._preheatTimer);
      this._preheatTimer = undefined;
    }
    this._preheatPending = undefined;
    this._preheatRequested = undefined;
    this._preheatAwaiting = undefined;
  }

  /** The instant a reported ISO or Home Assistant datetime string is, read in
   * HA's time zone for the naive form the integration reports. */
  private _instantOf(value: string | undefined): number | undefined {
    if (!value) return undefined;
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(
      value,
    );
    if (m) {
      return zonedTimeToUtc(
        +m[1],
        +m[2],
        +m[3],
        +m[4],
        +m[5],
        +(m[6] ?? 0),
        this.hass?.config?.time_zone,
      );
    }
    const direct = Date.parse(value);
    return Number.isNaN(direct) ? undefined : direct;
  }

  /** The scheduled preheat instant, only while it lies ahead: a readable time
   * in the past means nothing is planned (a future integration may leave the
   * old value on the entity). One rule for every reader: the display, the
   * Schedule guard and the Cancel acknowledgement. */
  private _scheduledAt(s: SaunaState): number | undefined {
    const instant = this._instantOf(s.nextSessionIso);
    return instant !== undefined && instant > Date.now() ? instant : undefined;
  }

  /** Acknowledge a wait only with the result the action asked for: a cancel
   * when the schedule is gone, a schedule when the reported time is the
   * requested instant. Another future schedule may be shown, but it never
   * counts as a successful wait. */
  private _settlePreheat(s: SaunaState): void {
    if (this._preheatPending !== undefined) {
      if (
        this._preheatConfirmed(this._preheatPending, this._preheatRequested, s)
      ) {
        this._clearPreheatPending();
        this._preheatDraft = "";
      }
      return;
    }
    // After the bounded wait: only a late confirmation of the same request
    // clears its warning.
    const awaiting = this._preheatAwaiting;
    if (awaiting === undefined) return;
    if (this._preheatConfirmed(awaiting.action, awaiting.requested, s)) {
      this._preheatAwaiting = undefined;
      this._preheatError = undefined;
      // Settled late or in time, the draft is done: the form comes back empty.
      this._preheatDraft = "";
    }
  }

  /** Whether the entity now reports the result `action` asked for. */
  private _preheatConfirmed(
    action: "schedule" | "cancel",
    requested: string | undefined,
    s: SaunaState,
  ): boolean {
    const current = this._scheduledAt(s);
    if (action === "cancel") {
      // Only a readable entity with no schedule confirms a cancel; a missing
      // or unavailable one says nothing.
      return s.nextSessionKnown === true && current === undefined;
    }
    const instant = this._instantOf(requested);
    return (
      instant !== undefined && current !== undefined && current === instant
    );
  }

  private _step(s: SaunaState, dir: 1 | -1): void {
    if (!this.hass) return;
    const base = this._pendingTarget ?? s.targetTemp;
    if (base === undefined) return;
    // One click moves about five displayed degrees: 5 °C, or 3 °C (≈ 5 °F) in a
    // °F house. The value stays whole °C so what is shown is what the sauna gets.
    const step = this._tempUnit() === "°F" ? TEMP_STEP_F : TEMP_STEP;
    const next = Math.max(
      MIN_TEMP,
      Math.min(MAX_TEMP, Math.round(base + dir * step)),
    );
    this._pendingTarget = next;
    setTargetTemperature(this.hass, s, next, this._debug);
  }

  // Release this card's latch when any surface stops this device's session —
  // another card or a badge for the same device, or this card's own stop (which
  // dispatches the event). An app-started stop may produce no hass change, so
  // each surface needs the push to release its own latch.
  private _onSessionStopped = (e: Event): void => {
    const key = (e as CustomEvent<SessionStoppedDetail>).detail?.key;
    const cur = this._rawState();
    if (!cur || sessionKey(cur) !== key) return;
    this._runningLatch.notifyStopped();
    this._reflectLatchRelease();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    // A disconnected element disposed its cost controller; reconnect revives it
    // and asks for an update, so the readouts are synced again even when no new
    // hass or config arrives (HA reuses the instance when a dashboard is
    // edited or the card moves).
    if (this._costs.disposed) this._costs = this._newCostsController();
    this._reconnected = true;
    if (this._monthTable.disposed)
      this._monthTable = this._newMonthTableController();
    if (this._sessions.disposed) this._sessions = this._newStatsController();
    if (this._energy.disposed) this._energy = this._newStatsController();
    if (this._time.disposed) this._time = this._newStatsController();
    if (this._averages.disposed) {
      this._averages = new AverageController(() => this.requestUpdate());
    }
    if (this._last.disposed) {
      this._last = new LastSessionController(() => this.requestUpdate());
    }
    this.requestUpdate();
    window.addEventListener(SESSION_STOPPED_EVENT, this._onSessionStopped);
  }

  override disconnectedCallback(): void {
    window.removeEventListener(SESSION_STOPPED_EVENT, this._onSessionStopped);
    this._runningLatch.dispose();
    // A detached card keeps its fields; drop everything tied to the pass so a
    // re-attachment in a later pass cannot show the old start or curve.
    this._resetDeviceState();
    this._prevDeviceKey = undefined;
    this._costs.dispose();
    this._monthTable.dispose();
    this._monthResize?.disconnect();
    this._monthResize = undefined;
    this._observedMonth = undefined;
    this._monthLastWidth = undefined;
    this._monthSig = undefined;
    this._sessions.dispose();
    this._energy.dispose();
    this._time.dispose();
    this._averages.dispose();
    this._last.dispose();
    super.disconnectedCallback();
  }

  /**
   * The one place that drops everything tied to the shown device and pass: the
   * session start, the graph curves, the cooldown window and its lookups, the
   * local trend samples and the pending control state. Runs on disconnect and
   * when the card is re-pointed (another device or running entity). A new
   * config for the same device does NOT run it: the PassHistory identities
   * decide what that config changes, so the graph is not cleared in vain.
   * The device detector fields are kept out on purpose.
   */
  private _resetDeviceState(): void {
    this._sessionStart.reset();
    this._sessionStartTemp = undefined;
    this._heatup.reset();
    this._cooldown.reset();
    this._cooldownAnchor = undefined;
    this._coolingLatch.reset();
    this._cooldownReconstructFor = undefined;
    this._reconstructGate.reset();
    this._startLookup = undefined;
    this._prevGraphPhase = undefined;
    this._prevStatus = undefined;
    this._tempSamples = [];
    this._trendCtx = undefined;
    this._trendTarget = undefined;
    this._pendingTarget = undefined;
    this._startFailed = undefined;
    this._clearStartTimer();
    // End the preheat wait with the pass: its timer must not outlive the card,
    // and a re-attached card reads the entity state instead of a stale wait.
    this._preheatSeq++;
    this._clearPreheatPending();
    this._preheatError = undefined;
  }

  // Clear the optimistic target once the device reports the value we set, and
  // drop a stale "start failed" notice once the sauna is actually running.
  protected override updated(changed: PropertyValues): void {
    this._maybeMeasureMonth();
    if (!changed.has("hass") || !this.hass) return;
    const s = this._state();
    if (s) this._settlePreheat(s);
    if (s && pendingTargetSettled(this._pendingTarget, s.targetTemp)) {
      this._pendingTarget = undefined;
    }
    if (this._startFailed && s && this._powerOn(s)) {
      this._startFailed = undefined;
    }
    this._trackTemp(s);
  }

  // Drive the graph buffers BEFORE render (not in updated()), so a sample added
  // this beat is on screen the same beat — no one-frame lag and no extra render.
  protected override willUpdate(changed: PropertyValues): void {
    if (!this.hass) return;
    // Also advance on a config change: re-pointing device_id / integration /
    // entity_map selects a different raw state, and without advancing here the
    // old device's armed latch would be applied to it (stale "ready"/on). The
    // latch's context key resets itself once advance() sees the new state.
    // A re-attachment restarts it too: the pass state was dropped on disconnect
    // and no property changed in between.
    if (changed.has("hass") || changed.has("_config") || this._reconnected) {
      this._reconnected = false;
      this._advanceLatchAndGraph();
    }
    // The cost readouts follow every update, whatever triggered it: a hass
    // change, a new config, a bare re-render (latch release), a reconnect or a
    // clock-driven refresh. One place instead of an event-by-event call.
    const s = this._runningLatch.apply(this._rawState());
    this._syncCosts(s);
    this._syncMonthTable(s);
    this._syncSessions(s);
    this._syncEnergy(s);
    this._syncTime(s);
    this._syncAverages(s);
    this._syncLastSession(s);
  }

  // Advance the hold-phase latch once from the raw state, then drive the graph
  // with the latched state.
  private _advanceLatchAndGraph(): void {
    const raw = this._rawState();
    this._runningLatch.advance(raw);
    this._trackGraph(this._runningLatch.apply(raw));
  }

  // Feed the cost layer with the current sources and the figures this layout
  // actually shows, so statistics are only fetched for visible periods without
  // their own sensor.
  private _syncCosts(s: SaunaState | null): void {
    this._costs.sync(
      this.hass,
      {
        entities: this._config.cost_entities,
        currency: this._config.cost_currency,
        showCurrency: this._config.show_cost_currency,
        decimals: this._config.cost_decimals,
      },
      this._visibleCostKeys(s),
      this._formatLang,
    );
  }

  // Feed the month table. It is a card feature: off when disabled or in the
  // compact layout (no table there).
  private _syncMonthTable(s: SaunaState | null): void {
    const on =
      s !== null &&
      this._config.table === true &&
      this._effectiveLayout(s) !== "compact";
    const period: MonthTablePeriod = this._config.table_period ?? "month";
    const count =
      this._config.table_length ??
      (period === "week"
        ? DEFAULT_MONTH_TABLE_WEEKS
        : DEFAULT_MONTH_TABLE_MONTHS);
    this._monthTable.sync(
      this.hass,
      on && s ? monthSources(this.hass, s, this._config, period) : undefined,
      count,
      period,
    );
  }

  /** Cost figures on screen: the active layout's items plus the start button. */
  private _visibleCostKeys(s: SaunaState | null): Set<CostKey> {
    const keys = new Set<CostKey>();
    const layout = s ? this._effectiveLayout(s) : this._layout;
    for (const item of this._shownItemKeys(layout)) {
      const key = costKeyOfItem(item);
      if (key) keys.add(key);
    }
    // The start cost is only looked up when something shows it: the start
    // button (in compact always, elsewhere only with the main area), and only
    // while the sauna is off (the button turns it off otherwise). A cost_start
    // tile is handled by the lists above.
    if (
      this._config.show_start_cost !== false &&
      this._startButtonShown(s) &&
      !(s && this._powerOn(s))
    ) {
      keys.add("start");
    }
    return keys;
  }

  /** Whether the start/stop button is on screen, so its cost could show. */
  private _startButtonShown(s: SaunaState | null): boolean {
    if (this._controls === "none") return false;
    if (s && this._controlsHidden(s)) return false;
    const layout = s ? this._effectiveLayout(s) : this._layout;
    return layout === "compact" || this._showMain;
  }

  // Feed the session layer with the statistics-backed figures this layout
  // actually shows, so no request is made for a hidden item.
  private _syncSessions(s: SaunaState | null): void {
    this._sessions.sync(
      this.hass,
      sessionFigures(
        this.hass,
        s,
        this._visibleSessionStats(s),
        this._config.session_entities,
      ),
    );
  }

  /** Statistics-backed session figures on screen: the active layout's items. */
  private _visibleSessionStats(s: SaunaState | null): Set<SessionFigureKey> {
    const figures = new Set<SessionFigureKey>();
    const layout = s ? this._effectiveLayout(s) : this._layout;
    for (const item of this._shownItemKeys(layout)) {
      const figure = sessionFigureOfItem(item);
      if (figure) figures.add(figure);
    }
    return figures;
  }

  // Same for the energy figures: only what the layout shows is requested.
  private _syncEnergy(s: SaunaState | null): void {
    this._energy.sync(
      this.hass,
      energyFigures(
        this.hass,
        s,
        this._visibleEnergyStats(s),
        this._config.energy_entities,
      ),
    );
  }

  /** Statistics-backed energy figures on screen: the active layout's items. */
  private _visibleEnergyStats(s: SaunaState | null): Set<EnergyStatKey> {
    const figures = new Set<EnergyStatKey>();
    const layout = s ? this._effectiveLayout(s) : this._layout;
    for (const item of this._shownItemKeys(layout)) {
      const figure = energyStatKeyOfItem(item);
      if (figure) figures.add(figure);
    }
    return figures;
  }

  // Same for the sauna time figures.
  private _syncTime(s: SaunaState | null): void {
    this._time.sync(
      this.hass,
      timeFigures(
        this.hass,
        s,
        this._visibleTimeStats(s),
        this._config.time_entities,
      ),
    );
  }

  /** Sauna time figures on screen: the active layout's items. */
  private _visibleTimeStats(s: SaunaState | null): Set<TimeStatKey> {
    const figures = new Set<TimeStatKey>();
    const layout = s ? this._effectiveLayout(s) : this._layout;
    for (const item of this._shownItemKeys(layout)) {
      const figure = timeStatKeyOfItem(item);
      if (figure) figures.add(figure);
    }
    return figures;
  }

  // Averages over the period the user chose, only for the shown items.
  private _syncAverages(s: SaunaState | null): void {
    this._averages.sync(
      this.hass,
      {
        count: this._config.session_entities?.total ?? s?.entities.records,
        length:
          this._config.time_entities?.total ?? s?.entities.totalBathingHours,
        energy: this._config.energy_entities?.total ?? s?.entities.energy,
        cost: this._config.cost_entities?.total,
      },
      this._visibleAverageKeys(s),
      {
        choice: this._config.average_period,
        lang: this._formatLang,
        cost: {
          entities: this._config.cost_entities,
          currency: this._config.cost_currency,
          showCurrency: this._config.show_cost_currency,
          decimals: this._config.cost_decimals,
        },
      },
    );
  }

  /** Average figures on screen: the active layout's items. */
  private _visibleAverageKeys(s: SaunaState | null): Set<AverageKey> {
    const keys = new Set<AverageKey>();
    const layout = s ? this._effectiveLayout(s) : this._layout;
    for (const item of this._shownItemKeys(layout)) {
      const key = averageKeyOfItem(item);
      if (key) keys.add(key);
    }
    return keys;
  }

  // The most recent session, only for the shown fields.
  private _syncLastSession(s: SaunaState | null): void {
    this._last.sync(this.hass, s, this._visibleLastSessionFields(s), {
      lang: this._formatLang,
      cost: {
        entities: this._config.cost_entities,
        currency: this._config.cost_currency,
        showCurrency: this._config.show_cost_currency,
        decimals: this._config.cost_decimals,
      },
    });
  }

  /** Last-session fields on screen: the active layout's items. */
  private _visibleLastSessionFields(
    s: SaunaState | null,
  ): Set<LastSessionField> {
    const fields = new Set<LastSessionField>();
    const layout = s ? this._effectiveLayout(s) : this._layout;
    for (const item of this._shownItemKeys(layout)) {
      const field = lastSessionFieldOfItem(item);
      if (field) fields.add(field);
    }
    return fields;
  }
  // Reflect a latch release that happened outside an update cycle: the grace
  // timer firing, or an explicit user stop. Both can occur with no hass change,
  // so re-render AND re-run the graph with the now-released state (the held → off
  // transition opens the cool-down anchor/history) — willUpdate skips that work
  // on a non-hass update. Don't advance() here: that could re-arm from a
  // still-running last sample instead of releasing.
  private _reflectLatchRelease(): void {
    if (!this.hass) return;
    // Re-run the graph with the released state (the held → off transition
    // opens the cool-down anchor/history); the cost readouts are synced by
    // willUpdate on the re-render this requests. Do not advance() here: that
    // could re-arm from a still-running last sample instead of releasing.
    this._trackGraph(this._runningLatch.apply(this._rawState()));
    this.requestUpdate();
  }

  /**
   * The identity of the shown device and pass source: integration, device and
   * the configured entity roles (the entity map, or for an auto-detected
   * integration the registry-resolved ids). It never depends on which entities
   * happen to exist or have a value right now, so a temporarily missing entity
   * cannot look like a new device. A real config change does change it.
   */
  private _deviceKey(s: SaunaState | null): string {
    const e = this._config.entity_map ?? {};
    return [
      this._config.integration ?? "",
      this._config.device_id ?? s?.deviceId ?? "",
      e.power ?? s?.entities?.power ?? "",
      e.heating ?? s?.entities?.heating ?? "",
      e.thermostat ?? s?.entities?.thermostat ?? "",
      e.currentTemperature ?? s?.entities?.currentTemperature ?? "",
    ].join("|");
  }

  /** The running entity to track the pass on: the configured role first, then
   * whatever the adapter resolved. A missing state does not change it. */
  private _startEntity(s: SaunaState): string | undefined {
    const e = this._config.entity_map ?? {};
    return (
      e.heating ??
      e.power ??
      e.thermostat ??
      s.entities.heating ??
      s.entities.power ??
      s.entities.thermostat
    );
  }

  // Drive the graph phase model and per-phase sample buffers. Kept independent of
  // _trackTemp/_tempSamples above (those serve _localEta and reset on a ~20-min
  // window); the graph needs longer, phase-specific buffers.
  private _trackGraph(s: SaunaState | null): void {
    const now = Date.now();
    // A re-pointed card (another device or running entity) must not keep the
    // previous one's session start, buffers or status edge. Only a real
    // identity change counts: the key comes from the configuration, so a
    // temporarily missing entity never looks like a re-point. Without a state
    // there is nothing to compare, so the key is left as it was.
    if (s) {
      const key = this._deviceKey(s);
      if (this._prevDeviceKey !== undefined && key !== this._prevDeviceKey) {
        this._resetDeviceState();
      }
      this._prevDeviceKey = key;
      // The tracker owns the session boundaries (start, short pauses, end).
      // A moment without state is no information at all: feeding it would
      // look like a device change and end the pass. Only a real state is
      // tracked, on the configured running entity.
      this._sessionStart.track(
        s.deviceId,
        this._startEntity(s),
        s.powerOn,
        now,
        s.powerChangedAt,
      );
    }
    // The heat-up curve belongs to one pass. Its identity is everything that
    // decides which points belong there: device, temperature sensor, running
    // entity and the tracker's generation. A changed point starts a new
    // curve; a short pause does not. The start may be unknown: own points
    // are still collected, and the backfill waits until it is known.
    if (s) {
      this._heatup.open(
        `${this._deviceKey(s)}|${this._sessionStart.generation}`,
        this._sessionStart.start,
      );
    }
    // The anchor may have opened before the start was known (a late lookup, a
    // re-pointed card). Fill it in when the start arrives, so include-heatup
    // still extends the curve back; an earlier from makes PassHistory refetch.
    if (
      this._cooldownAnchor !== undefined &&
      this._cooldownAnchor.heatupStart === undefined &&
      this._sessionStart.start !== undefined &&
      this._sessionStart.start < this._cooldownAnchor.startedAt
    ) {
      this._cooldownAnchor = {
        ...this._cooldownAnchor,
        heatupStart: this._sessionStart.start,
      };
    }
    const status = s?.status;
    const prev = this._prevStatus;

    // Capture the pre-heat (≈ room) temperature once, at the true session start —
    // the off → powered transition. Keying on `prev === "off"` means mid-session
    // thermostat cycling (ready → idle → heating, as the relay clicks back on)
    // never overwrites the baseline with a hot value, and a fresh mount
    // mid-session (`prev === undefined`) doesn't seed a wrong (hot) baseline.
    // Each new session re-seeds at its own power-on.
    if (
      prev === "off" &&
      (status === "heating" || status === "ready" || status === "idle") &&
      s?.currentTemp !== undefined
    ) {
      this._sessionStartTemp = s.currentTemp;
      dlog(this._debug, "session start captured", {
        startTemp: this._sessionStartTemp,
      });
    }

    // Open a cooldown window when a running sauna is switched off. The previous
    // state can be any powered one — heating, ready, or idle (a thermostat
    // off-cycle between heats is still a running session) — transitioning to
    // "off" (power off). We require a captured _sessionStartTemp, so this only
    // fires after a real heating session (the true pre-heat baseline) and never
    // on a mid-session mount, where we can't know how far the sauna has to cool.
    // The window opens when the sauna stopped, not when the tab saw it: the
    // session tracker dates the off edge (and never trusts a timestamp that
    // cannot be it), so one rule serves here and for the start.
    const opened = cooldownAnchorOnStop(
      prev,
      status,
      this._sessionStartTemp,
      this._cooldownTargetC(),
      DEFAULT_COOLDOWN_TARGET,
      this._sessionStart.offAt ?? now,
    );
    if (opened) {
      // Carry the heat-up start on the anchor: the tracker forgets it after a
      // long off, but the whole-session curve still needs it.
      this._cooldownAnchor = {
        ...opened,
        heatupStart: this._sessionStart.start,
      };
      dlog(this._debug, "cooldown anchor opened (live)", {
        anchor: opened,
        currentTemp: s?.currentTemp,
        targetTemp: s?.targetTemp,
      });
    } else if (
      (prev === "heating" || prev === "ready" || prev === "idle") &&
      status === "off"
    ) {
      // A stop with no live anchor — typically a mid-session mount/reload lost
      // _sessionStartTemp. The recorder-reconstruction path must rebuild it (and
      // it only fires above target — see _maybeReconstructCooldown).
      dlog(this._debug, "stop without live cooldown anchor", {
        sessionStartTemp: this._sessionStartTemp,
        currentTemp: s?.currentTemp,
        targetTemp: s?.targetTemp,
      });
    }

    // Close the cooldown window once the sauna is powered back on (an active
    // session owns the view again) or it has run its course (back to baseline /
    // 24h cap). A momentary unavailability (!s) only skips sampling — it must
    // not discard an in-progress cooldown.
    const poweredOn =
      s?.status === "heating" || s?.status === "ready" || s?.status === "idle";
    // An open window that belongs to an earlier pass (a tab that slept through
    // a whole new session) or has aged out says nothing about the pass that
    // ended last: drop it first, so the latch below judges that pass on its own
    // terms. A window that closes because the sauna cooled is still seen open
    // here, so the latch closes its own pass.
    if (this._cooldownAnchor && s && !poweredOn) {
      const end = this._passEnd(s);
      const earlier =
        end !== undefined &&
        end > this._cooldownAnchor.startedAt + STALE_ANCHOR_MS;
      if (earlier || now - this._cooldownAnchor.startedAt > COOLDOWN_MAX_MS) {
        this._cooldownAnchor = undefined;
        this._startLookup = undefined;
      }
    }
    // Before the window closes below: the rule still sees the open window.
    if (s) {
      this._coolingLatch.observe(s, this._rawCooling(s, now), this._passEnd(s));
    }
    if (this._cooldownAnchor && s) {
      if (
        poweredOn ||
        isCooldownExpired(this._cooldownAnchor, s.currentTemp, now)
      ) {
        this._cooldownAnchor = undefined;
        this._startLookup = undefined;
      }
    }

    // No live anchor but possibly still cooling after a reload — rebuild it from
    // the recorder (the in-memory anchor doesn't survive a reload).
    if (s && !this._cooldownAnchor) this._maybeReconstructCooldown(s, now);

    // The cooldown curve belongs to its anchor: a new anchor is a new curve,
    // no anchor leaves nothing behind. With include-heatup it starts at the
    // pass start carried on the anchor, otherwise at the shutoff. A momentary
    // unavailability keeps the curve.
    if (s) {
      const anchor = this._cooldownAnchor;
      if (anchor) {
        // The include choice is part of the identity: turning it off must
        // drop the heat-up points, and a later from alone would keep them.
        const include = this._config.cooldown_include_heatup !== false;
        this._cooldown.open(
          `${this._deviceKey(s)}|${anchor.startedAt}|${include ? "h" : "c"}`,
          include && anchor.heatupStart !== undefined
            ? anchor.heatupStart
            : anchor.startedAt,
        );
      } else {
        this._cooldown.reset();
      }
      this._fillCooldownStart(s, now);
    }

    const phase = s
      ? graphPhase(s.status, s.currentTemp, s.targetTemp, this._cooldownAnchor)
      : null;
    if (phase !== this._prevGraphPhase) {
      dlog(
        this._debug,
        `graph phase ${this._prevGraphPhase ?? "none"} → ${phase ?? "none"}`,
        {
          status,
          currentTemp: s?.currentTemp,
          targetTemp: s?.targetTemp,
          cooldownAnchor: this._cooldownAnchor,
        },
      );
      this._prevGraphPhase = phase;
    }

    if (phase === "heatup" && s?.currentTemp !== undefined) {
      this._heatup.add(now, s.currentTemp);
    }

    if (phase === "cooldown" && s?.currentTemp !== undefined) {
      this._cooldown.add(now, s.currentTemp);
    }

    // Only backfill from the recorder for a graph that will actually be shown —
    // a disabled curve (show_*_graph: false) must not trigger history fetches.
    const shownPhase = s ? this._graphPhaseFor(s) : null;
    if (s && shownPhase === "heatup") {
      this._backfill(this._heatup, s.entities.currentTemperature, now);
    }
    if (s && shownPhase === "cooldown") {
      this._backfill(this._cooldown, s.entities.currentTemperature, now);
    }
    // Only a surface that shows the ready time needs the session start.
    if (s && this._needsSessionStart(s))
      this._sessionStart.maybeFetch(this.hass, now);

    // Keep the last real status across a moment without state (or an
    // unavailable device, whose status is unknown), so a pass that ended
    // meanwhile still shows its running -> off edge.
    if (s && status !== "unknown") this._prevStatus = status;
  }

  /**
   * Reconstruct a cooldown window after a page reload: when the sauna is off but
   * still above the target, ask the recorder for the switch's last on→off time
   * within 24h. If found, open an anchor at that time (baseline = the target) and
   * backfill the falling curve. Runs at most once per off-episode. The runtime
   * ambient (session-start temp) is lost across a reload, so the target falls
   * back to DEFAULT_COOLDOWN_TARGET when not explicitly configured.
   */
  private _maybeReconstructCooldown(s: SaunaState, now: number): void {
    // A cooldown this card saw close (cooled, or aged out) is over: the
    // recorder would find the same pass and open it again. A later pass end
    // is a new pass, which the latch lets through.
    if (
      this._cooldownAnchor ||
      this._coolingLatch.closed(s, this._passEnd(s))
    ) {
      return;
    }
    // The conditions above already stop a retry by themselves (an anchor or a
    // powered-on sauna), so the gate only paces a failed lookup.
    if (!this._reconstructGate.mayAsk(now)) return;
    // The reconstructed window only feeds the graph; skip the recorder calls
    // when the main area (and with it every graph) is hidden.
    if (!this._showMain) return;
    if (this._config.show_cooldown_graph === false) return;
    const target = this._cooldownTargetC() ?? DEFAULT_COOLDOWN_TARGET;
    if (s.status !== "off") return;
    if (s.currentTemp === undefined || s.currentTemp <= target) {
      dlog(this._debug, "cooldown reconstruct skipped: not above target", {
        currentTemp: s.currentTemp,
        target,
      });
      return;
    }
    if (!this.hass?.callWS) return;
    const switchId = s.entities.power;
    if (!switchId) return;
    // Once per off-episode: the switch and its last change identify it, so a
    // tab that slept does not take a new episode for the old attempt.
    const episode = `${switchId}|${this.hass.states[switchId]?.last_changed ?? ""}`;
    if (this._cooldownReconstructFor === episode) return;
    this._cooldownReconstructFor = episode;
    this._reconstructGate.asked();

    const since = new Date(now - COOLDOWN_MAX_MS);
    fetchLastSession(this.hass, switchId, since, new Date(now))
      .then((session) => {
        this._reconstructGate.settled(Date.now());
        // An empty answer is final: there is no session to reconstruct.
        if (session === null) return;
        // Re-validate against the latest state — nothing flipped under us, and
        // the card still points at the same device and switch.
        const cur = this._state();
        if (
          !cur ||
          cur.deviceId !== s.deviceId ||
          cur.entities.power !== switchId ||
          this._cooldownAnchor ||
          this._coolingLatch.closed(cur, this._passEnd(cur)) ||
          cur.status !== "off" ||
          cur.currentTemp === undefined ||
          cur.currentTemp <= target
        ) {
          return;
        }
        // Anchor at the shutoff (24h cap counts from there); with include-heatup
        // the curve extends back to the session's power-on.
        // The anchor carries the whole session: the curve can extend back
        // to the heat-up start even after a reload.
        this._cooldownAnchor = {
          startedAt: session.offTime,
          baselineTemp: target,
          heatupStart: session.onTime,
        };
        dlog(this._debug, "reconstructed cooldown from recorder", {
          offTime: session.offTime,
          onTime: session.onTime,
          baselineTemp: target,
        });
        // The anchor is all the curve needs: the same path as a live stop
        // opens the window, samples and backfills it.
        this._trackGraph(this._runningLatch.apply(this._rawState()));
      })
      .catch(() => {
        // An error is not "nothing recorded": try again after the interval.
        this._reconstructGate.settled(Date.now());
        this._cooldownReconstructFor = undefined;
      });
  }

  /** Backfill a curve from the recorder once its window is shown; re-renders
   * when the reply has landed. */
  private _backfill(
    history: PassHistory,
    entityId: string | undefined,
    now: number,
  ): void {
    const hass = this.hass;
    if (!hass?.callWS || !entityId) return;
    const reply = history.backfill(
      (from, to) => fetchHistory(hass, entityId, new Date(from), new Date(to)),
      now,
    );
    if (reply) void reply.then(() => this.requestUpdate());
  }

  /**
   * Fill the anchor's heat-up start from the recorder's last completed switch
   * session, which still knows both on and off time long after the shutoff
   * (the session-start tracker forgets the start once the off gap ends, and
   * its history answer for a finished pass can never be used). At most one
   * lookup per anchor: an empty answer is final, a failed one is retried
   * sparsely. The answer is used only when its off time belongs to the anchor.
   */
  private _fillCooldownStart(s: SaunaState, now: number): void {
    const anchor = this._cooldownAnchor;
    if (!anchor || anchor.heatupStart !== undefined) return;
    if (this._config.cooldown_include_heatup === false) return;
    if (this._graphPhaseFor(s) !== "cooldown") return;
    const switchId = s.entities.power;
    if (!switchId || !this.hass?.callWS) return;
    const prev = this._startLookup;
    if (prev?.anchor === anchor.startedAt) {
      if (prev.state !== "failed") return;
      if (now - prev.at < START_LOOKUP_RETRY_MS) return;
    }
    this._startLookup = { anchor: anchor.startedAt, at: now, state: "pending" };
    fetchLastSession(
      this.hass,
      switchId,
      new Date(now - COOLDOWN_MAX_MS),
      new Date(now),
    )
      .then((session) => {
        if (this._startLookup?.anchor !== anchor.startedAt) return;
        if (this._cooldownAnchor?.startedAt !== anchor.startedAt) return;
        this._startLookup.state = "done";
        if (
          !session ||
          Math.abs(session.offTime - anchor.startedAt) > START_LOOKUP_MATCH_MS
        ) {
          // Nothing recorded, or a session that is not this anchor: final.
          return;
        }
        this._cooldownAnchor = {
          ...this._cooldownAnchor,
          heatupStart: session.onTime,
        };
        // The curve wants the earlier window now: reopen it right away.
        this._trackGraph(this._runningLatch.apply(this._rawState()));
      })
      .catch(() => {
        if (this._startLookup?.anchor === anchor.startedAt) {
          this._startLookup.state = "failed";
        }
      });
  }

  /**
   * Whether anything on the card shows the ready time right now: the heat-up
   * graph, the line under the progress bar, the header status badge, or an
   * `eta` / `remaining` (without a real countdown) tile or slot. Only then is
   * the session start looked up.
   */
  private _needsSessionStart(s: SaunaState): boolean {
    if (s.status !== "heating") return false;
    const layout = this._effectiveLayout(s);
    if (this._showMain) {
      // Dashboard: the graph and the "ready at" line under the bar.
      if (layout === "status-dashboard") return true;
      // Hero: only the graph.
      if (layout === "thermostat-hero" && this._graphPhaseFor(s) === "heatup")
        return true;
    }
    if (layout !== "compact" && this._showStatus) return true;
    const keys = this._shownItemKeys(layout);
    if (keys.includes("eta") || keys.includes("ready_at")) return true;
    return (
      keys.includes("remaining") &&
      !(s.remainingMinutes !== undefined && s.remainingMinutes > 0)
    );
  }

  /** Item keys the current layout shows as tiles or slots. */
  private _shownItemKeys(layout: SaunaLayout): BadgeItemKey[] {
    if (layout === "compact") {
      const slots = { ...DEFAULT_COMPACT_SLOTS, ...this._config.compact_slots };
      return [slots.left, slots.mid, slots.right]
        .map((e) => tileItemKey(e))
        .filter(isBadgeItemKey);
    }
    const keys =
      layout === "thermostat-hero"
        ? this._config.hero_items
        : (this._config.dashboard_tiles ?? DEFAULT_DASHBOARD_TILES);
    return (keys ?? []).map((e) => tileItemKey(e)).filter(isBadgeItemKey);
  }

  // Accumulate temperature samples while heating so _localEta can estimate a
  // countdown. Records on a temperature change (or at most once a minute) and
  // keeps a trailing ~20-minute window; clears on a fresh heat-up / target.
  private _trackTemp(s: SaunaState | null): void {
    // No state is no information: keep the trend samples for when it returns.
    if (!s) return;
    if (s.status !== "heating" || s.currentTemp === undefined) {
      this._tempSamples = [];
      this._trendCtx = undefined;
      return;
    }
    // The device identity plus the last known target: a temporarily missing
    // target must not throw the trend away, a changed one still resets it.
    if (s.targetTemp !== undefined) this._trendTarget = s.targetTemp;
    const ctx = `${this._deviceKey(s)}|${this._trendTarget ?? ""}`;
    if (ctx !== this._trendCtx) {
      this._trendCtx = ctx;
      this._tempSamples = [];
    }
    const now = Date.now();
    const last = this._tempSamples[this._tempSamples.length - 1];
    if (!last || last.temp !== s.currentTemp || now - last.t >= 60000) {
      this._tempSamples.push({ t: now, temp: s.currentTemp });
    }
    const cutoff = now - 20 * 60000;
    this._tempSamples = this._tempSamples.filter((p) => p.t >= cutoff);
  }

  /** Minutes until the sauna reaches target, or undefined when unknown. */
  private _eta(s: SaunaState): number | undefined {
    // Prefer the integration's temp_trend-based estimate (smoother) when the
    // sensor is enabled; otherwise fall back to our own observed trend.
    return s.readyEtaMinutes ?? this._localEta(s);
  }

  /**
   * The one ready-time rule the card's text and the graph share. Early in a
   * session the trend ETA is unusable (measured mean error 278 min at minute
   * 10, 112 at 15, 24 at 20), so a quarter of the heater's warm-up estimate is
   * used instead: start + heat_up_time. From then on the current ETA wins
   * (6-10 min mean error from minute 30). Without heat_up_time the first
   * 20 minutes get no forecast. Returns epoch ms.
   */
  private _forecastReadyAt(s: SaunaState, now: number): number | undefined {
    const clock = s.readyAtIso === undefined ? NaN : Date.parse(s.readyAtIso);
    return forecastReadyAt({
      now,
      start: this._sessionStart.start,
      heatUpMin: s.heatUpMinutes,
      etaMin: this._eta(s),
      readyAtMs: Number.isFinite(clock) ? clock : undefined,
      learnedMin: s.status === "heating" ? s.estimatedHeatUpMinutes : undefined,
    });
  }

  /** Minutes until ready for the card's text, from the shared rule. */
  private _etaMinutes(s: SaunaState, now: number): number | undefined {
    const at = this._forecastReadyAt(s, now);
    return at === undefined
      ? undefined
      : Math.max(1, Math.round((at - now) / 60000));
  }

  /** The state items render from: while heating, the shared ready-time
   * estimate replaces the integration's raw one, so every place that shows
   * time-to-ready agrees. */
  private _displayState(s: SaunaState): SaunaState {
    // The pass lengths carry the heat-up rule once, for every surface.
    const base = withPassLengths(s, this._config.include_heat_up !== false);
    if (s.status !== "heating") return base;
    const now = Date.now();
    const at = this._forecastReadyAt(base, now);
    return {
      ...base,
      readyEtaMinutes:
        at === undefined
          ? undefined
          : Math.max(1, Math.round((at - now) / 60000)),
      // ready_at shows the same forecast as the eta item and the graph, not the
      // integration's own timestamp.
      readyAtIso: at === undefined ? undefined : new Date(at).toISOString(),
    };
  }

  /** Wall-clock HH:mm in the card's locale. */
  private _timeLabel(t: number): string {
    return formatClock(t, this._timeDisplay);
  }

  /** The display settings: language, 12/24 hour choice and time zone. */
  private get _timeDisplay(): TimeDisplay {
    return timeDisplay(this.hass, this._formatLang);
  }

  /** Ready-ETA derived from our own observed temperature samples. */
  private _localEta(s: SaunaState): number | undefined {
    if (
      s.status !== "heating" ||
      s.currentTemp === undefined ||
      s.targetTemp === undefined ||
      s.currentTemp >= s.targetTemp
    ) {
      return undefined;
    }
    const pts = this._tempSamples;
    if (pts.length < 2) return undefined;
    const last = pts[pts.length - 1];
    // Rate from the recent slope (last ETA_RATE_WINDOW_MS), not the whole buffer.
    const recent = pts.filter((p) => last.t - p.t <= ETA_RATE_WINDOW_MS);
    const first = recent[0];
    const dtMin = (last.t - first.t) / 60000;
    const dTemp = last.temp - first.temp;
    // Need a meaningful, rising span before estimating.
    if (dtMin < 2 || dTemp <= 0) return undefined;
    const rate = dTemp / dtMin; // °C per minute
    const raw = (s.targetTemp - s.currentTemp) / rate;
    if (!isFinite(raw) || raw <= 0) return undefined;
    // Round to the nearest 5 min — it's an estimate, and this curbs flicker.
    return Math.max(5, Math.round(raw / 5) * 5);
  }

  private _clearStartTimer(): void {
    if (this._startTimer !== undefined) {
      window.clearTimeout(this._startTimer);
      this._startTimer = undefined;
    }
  }

  private _setActive(s: SaunaState, active: boolean): void {
    if (!this.hass) return;
    // Any fresh start/stop supersedes a prior attempt's pending detection and
    // its notice.
    this._clearStartTimer();
    this._startFailed = undefined;
    if (active) {
      // The proactive door notice is part of an actual start attempt only (not
      // shown for an idle sauna resting with the door open): if the door is open
      // now the device will refuse, so say so at once instead of after the grace.
      if (s.doorOpen) this._startFailed = "warn.cannot_start_door";
      // Re-check after the grace period: clear if it actually started, else
      // surface why it didn't — instead of a silent on→off blink.
      this._startTimer = window.setTimeout(() => {
        this._startTimer = undefined;
        const cur = this._state();
        if (!cur) return;
        this._startFailed = this._powerOn(cur)
          ? undefined
          : this._failureReason(cur);
      }, START_GRACE_MS);
    }
    // Honour an in-flight stepper adjustment when starting a session.
    const result = setActive(
      this.hass,
      { ...s, targetTemp: this._effectiveTarget(s) },
      active,
      this._debug,
    );
    if (!active) {
      // Release the hold-phase latch only once the stop has actually succeeded —
      // not before, and not on failure. After an app-started session is stopped,
      // the raw state (switch off, still warm) looks exactly like a PID gap, so
      // notifyStopped() drops the latch and re-renders (the stop itself may
      // produce no hass change, and notifyStopped only mutates the non-reactive
      // latch). A rejected or undispatched stop leaves the latch armed: the
      // session may still be running, and showing it off would hide the failure.
      // Announce the stop for every surface of this device — this card, another
      // card, a badge — so each releases its own latch (an app-started stop may
      // produce no hass change to observe). This card's own _onSessionStopped
      // listener handles it too, so the release path is unified here.
      const release = () =>
        window.dispatchEvent(
          new CustomEvent(SESSION_STOPPED_EVENT, {
            detail: { key: sessionKey(s) },
          }),
        );
      if (result) void result.then((ok) => ok && release());
    }
  }

  /** Best-known reason a start was refused, as an i18n key. */
  private _failureReason(s: SaunaState): string {
    if (s.doorOpen) return "warn.cannot_start_door";
    return "warn.start_failed";
  }

  /**
   * The notice to show in the dashboard progress slot / hero+compact banner for
   * the current/last start attempt: the door-open block reads as a caution
   * (warn), other failures as an error. Null when there's nothing to say — in
   * particular, an idle sauna with the door open shows nothing.
   */
  private _startNotice(): { key: string; kind: "error" | "warn" } | null {
    if (!this._startFailed) return null;
    const kind =
      this._startFailed === "warn.cannot_start_door" ? "warn" : "error";
    return { key: this._startFailed, kind };
  }

  /** Optimistic pending target if set, otherwise the device's reported target. */
  private _effectiveTarget(s: SaunaState): number | undefined {
    return this._pendingTarget ?? s.targetTemp;
  }

  private _powerOn(s: SaunaState): boolean {
    // Single source of truth: the derived on/off in SaunaState already folds in
    // the power switch, climate mode, heat_on and real power draw — so an
    // app-started session (switch.power off) still reads on, and a manual
    // climate-only sauna is covered via the climate-mode fallback in build-state.
    return s.powerOn === true;
  }

  private _tempStepper(s: SaunaState): TemplateResult {
    const thermo = s.entities.thermostat;
    const thermoState = thermo ? this.hass?.states[thermo]?.state : undefined;
    const disabled =
      s.targetTemp === undefined ||
      !thermo ||
      entityUnavailable(thermoState) ||
      this._controlsLocked(s);
    const shown = this._effectiveTarget(s);
    const tt = this._t("label.target_temperature");
    return html`<div class="stepper">
      <button
        type="button"
        class="step"
        ?disabled=${disabled}
        @click=${() => this._step(s, -1)}
        aria-label="${tt} −${TEMP_STEP}°"
      >
        −
      </button>
      <span class="tval">${this._temp(shown)}</span>
      <button
        type="button"
        class="step"
        ?disabled=${disabled}
        @click=${() => this._step(s, 1)}
        aria-label="${tt} +${TEMP_STEP}°"
      >
        +
      </button>
    </div>`;
  }

  private _cta(s: SaunaState): TemplateResult {
    // On/off target: a mapped power switch, else the thermostat — a manual
    // climate-only sauna switches the climate entity itself.
    const ctlId = s.entities.power ?? s.entities.thermostat;
    const ctlState = ctlId ? this.hass?.states[ctlId]?.state : undefined;
    const on = this._powerOn(s);
    // A remote-off action that keeps the button (disable_start/lock/compact*)
    // disables *starting* — stopping a running sauna is never blocked (the gate
    // requires the sauna to be off). hide_controls removes the button instead.
    const remoteBlocked = this._remoteBlocked(s);
    const unavailable = !ctlId || entityUnavailable(ctlState) || remoteBlocked;
    // Reason on hover: prefer the door message (more actionable) when the door is
    // what's open, else the generic remote-not-allowed message.
    const title = remoteBlocked
      ? this._t(
          s.doorOpen ? "warn.cannot_start_door" : "warn.remote_not_allowed",
        )
      : nothing;
    // The cost of starting now, on the start button only (never on the stop
    // button), and only when a start cost is readable.
    const cost =
      !on && this._config.show_start_cost !== false
        ? this._costs.snapshot.costs.start
        : undefined;
    return html`<div class="cta">
      <button
        type="button"
        class="btn ${on ? "" : "primary"} ${cost ? "with-cost" : ""}"
        ?disabled=${unavailable}
        title=${title}
        @click=${() => this._setActive(s, !on)}
      >
        ${on
          ? this._t("action.turn_off")
          : cost
            ? html`<span>${this._t("action.start_session")}</span
                ><span class="cta-gap" aria-hidden="true"></span
                ><span class="cost"
                  >(${cost.text}${cost.unit ? ` ${cost.unit}` : ""})</span
                >`
            : this._t("action.start_session")}
      </button>
    </div>`;
  }

  override render(): TemplateResult | typeof nothing {
    if (!this.hass) return nothing;
    const s = this._state();
    if (!s) {
      return html`<ha-card>
        <div class="empty">${this._t("card.no_device")}</div>
      </ha-card>`;
    }
    switch (this._effectiveLayout(s)) {
      case "thermostat-hero":
        return this._renderHero(s);
      case "compact":
        return this._renderCompact(s);
      default:
        return this._renderDashboard(s);
    }
  }

  // ---- shared partials ----

  private _statusBadge(s: SaunaState): TemplateResult {
    const etaMin =
      s.status === "heating" ? this._etaMinutes(s, Date.now()) : undefined;
    const eta =
      etaMin !== undefined
        ? ` · ${this._t("common.minutes", { count: etaMin })}`
        : "";
    // Remote-off cue: the status pill keeps its text (the sauna is off, so "off")
    // but its icon becomes a lock — a visual signal that reads without hover.
    const shown = displayStatus(s);
    const icon = this._remoteBlocked(s) ? LOCK_ICON : STATUS_ICON[shown];
    const inner = html`<ha-icon icon=${icon}></ha-icon> ${this._t(
        STATUS_KEY[shown],
      )}${eta}`;
    return this._readout(
      MI_TAG.span,
      `badge status-${shown}`,
      this._miId(s, "thermostat"),
      this._t("label.status"),
      inner,
    );
  }

  private _doorWarning(s: SaunaState): TemplateResult | typeof nothing {
    if (!(s.doorOpen && s.heatingActive)) return nothing;
    return html`<div class="warn" role="alert">
      <ha-icon icon="mdi:alert"></ha-icon>${this._t("label.door")}:
      ${this._t("door.open")}
    </div>`;
  }

  private _controlChips(s: SaunaState): TemplateResult | typeof nothing {
    // A lock / compact_locked remote action greys every chip out.
    const locked = this._controlsLocked(s);
    // The power chip toggles the heater on/off — turning it on IS a start, so it
    // must respect the same block as the start button (e.g. an open door). The
    // auxiliary chips (light, fan, steamer) stay usable under disable_start.
    const startBlocked = this._remoteBlocked(s);
    const wanted = this._config.buttons;
    const shown = CONTROLS.filter(
      (c) => s.entities[c.key] && (!wanted || wanted.includes(c.key)),
    );
    // No empty row when no chip is left.
    if (!shown.length) return nothing;
    return html`<div class="chips">
      ${shown.map((c) => {
        const isPower = c.key === "power";
        const st = this.hass?.states[s.entities[c.key]]?.state;
        const unavailable = entityUnavailable(st);
        // Power is a session concept, not a raw switch: an app-started session
        // leaves switch.power off while running, so its on-state and its toggle
        // must go through the same derived truth + set_session path as the CTA —
        // otherwise the chip reads "off" mid-session and tapping it would turn
        // the switch on instead of stopping the sauna. Aux chips stay raw.
        const on = isPower ? this._powerOn(s) : st === "on";
        const blocked = isPower && startBlocked;
        const label = this._t(c.labelKey);
        const stateText = this._t(
          unavailable ? "common.unavailable" : on ? "common.on" : "common.off",
        );
        const title = blocked
          ? this._t(
              s.doorOpen ? "warn.cannot_start_door" : "warn.remote_not_allowed",
            )
          : `${label}: ${stateText}`;
        // State is exposed in text (aria-label), not by colour alone (a11y).
        // Keyboard-operable: power starts/stops the session, aux toggles the switch.
        const toggle = isPower
          ? () => this._setActive(s, !on)
          : () => this._toggle(s, c.key);
        return html`<button
          type="button"
          class="chip ${on ? "on" : ""} ${unavailable ? "unavailable" : ""}"
          ?disabled=${unavailable || locked || blocked}
          aria-pressed=${on}
          aria-label="${label}: ${stateText}"
          title="${title}"
          @click=${toggle}
        >
          <ha-icon icon=${c.icon}></ha-icon>${label}
        </button>`;
      })}
    </div>`;
  }

  /** Preset chips: one per configured preset, the active one highlighted.
   * Applying a preset only sets temperature/duration; it never starts the heater. */
  private _presetChips(s: SaunaState): TemplateResult {
    const locked = this._controlsLocked(s);
    return html`<div class="chips presets">
      ${(s.presetModes ?? []).map((preset) => {
        const on = s.activePreset === preset;
        return html`<button
          type="button"
          class="chip ${on ? "on" : ""}"
          ?disabled=${locked}
          aria-pressed=${on}
          title=${preset}
          @click=${() => this._setPreset(s, preset)}
        >
          <ha-icon icon="mdi:playlist-star"></ha-icon>${preset}
        </button>`;
      })}
    </div>`;
  }

  /** Smart-preheat control: when nothing is scheduled, a "ready by" time picker;
   * when scheduled, the target time, computed start, calibration note and a
   * cancel button. */
  private _preheat(s: SaunaState): TemplateResult {
    const locked = this._controlsLocked(s);
    const pending = this._preheatPending;
    // Only the entity confirms a schedule, only a readable entity says there
    // is none, and only a time ahead counts as one. While a request waits,
    // the form shows it as pending (its button and field disabled), never the
    // requested time as if it were already scheduled.
    const scheduled = this._scheduledAt(s) !== undefined;
    const scheduledIso = scheduled ? s.nextSessionIso : undefined;
    const known = s.nextSessionKnown === true;
    const blocked = locked || pending !== undefined || !known;
    // With the date unless it is today: a preheat can be days ahead.
    const fmt = (iso?: string): string => {
      const at = this._instantOf(iso);
      return at === undefined ? "" : formatSessionTime(at, this._timeDisplay);
    };
    return html`<div class="preheat">
      <div class="preheat-head">
        <ha-icon icon="mdi:clock-start"></ha-icon>
        <span>${this._t("preheat.title")}</span>
        ${!scheduled && !known
          ? html`<span class="preheat-cal"
              >${this._t("common.unavailable")}</span
            >`
          : nothing}
      </div>
      ${scheduled || pending === "cancel"
        ? html`<div class="preheat-info">
            ${scheduled
              ? html`<span
                    >${this._t("label.preheat_ready_by")}:
                    ${fmt(scheduledIso)}</span
                  >
                  ${s.plannedStartIso
                    ? html`<span
                        >${this._t("label.preheat_starts")}:
                        ${fmt(s.plannedStartIso)}</span
                      >`
                    : nothing}
                  ${s.plannedTargetTemp !== undefined
                    ? html`<span
                        >${this._t("label.target_temperature")}:
                        ${this._temp(s.plannedTargetTemp)}</span
                      >`
                    : nothing}
                  ${s.preheatCalibrated === false
                    ? html`<span class="preheat-cal"
                        >${this._t("label.preheat_calibrating")}</span
                      >`
                    : nothing}`
              : nothing}
            <button
              type="button"
              class="btn cancel"
              ?disabled=${locked || pending !== undefined}
              @click=${() => this._onCancelPreheat(s)}
            >
              ${pending === "cancel"
                ? this._t("action.cancelling_preheat")
                : this._t("action.cancel_preheat")}
            </button>
          </div>`
        : html`<form
            class="preheat-info"
            @submit=${(ev: Event) => this._onSchedulePreheat(s, ev)}
          >
            <input
              type="datetime-local"
              required
              .value=${this._preheatDraft}
              ?disabled=${blocked}
              aria-label=${this._t("label.preheat_ready_by")}
              @input=${this._onPreheatInput}
              @change=${this._onPreheatInput}
            />
            <button
              type="submit"
              class="btn"
              ?disabled=${blocked || !this._preheatDraft}
            >
              ${pending === "schedule"
                ? this._t("action.scheduling_preheat")
                : this._t("action.schedule_preheat")}
            </button>
          </form>`}
      ${this._preheatError
        ? html`<div class="warn" role="alert">${this._preheatError}</div>`
        : nothing}
    </div>`;
  }

  private _tile(
    label: string,
    value: string | typeof nothing,
    entityId?: string,
    icon?: string | TemplateResult,
    className = "tile",
    note?: { text: string; visible: boolean },
  ): TemplateResult | typeof nothing {
    if (value === nothing) return nothing;
    // A hidden note is still offered as a tooltip and to screen readers.
    const inner = html`<div class="k">
        ${icon ? iconTemplate(icon) : nothing}<span>${label}</span>
      </div>
      <div class="v" title=${note && !note.visible ? note.text : nothing}>
        ${value}
      </div>
      ${note?.visible ? html`<div class="note">${note.text}</div>` : nothing}
      ${note && !note.visible
        ? html`<span class="sr">${note.text}</span>`
        : nothing}`;
    return this._readout(MI_TAG.div, className, entityId, label, inner);
  }

  /** Render one catalog item as a tile; hides when its datum is absent. */
  private _itemTile(
    s: SaunaState,
    key: BadgeItemKey,
  ): TemplateResult | typeof nothing {
    const def = BADGE_ITEMS[key];
    const v = def.value(this._displayState(s), this._t);
    if (!v) return nothing;
    // An average can cover less than the chosen period; say since when, per
    // figure. Visibly only for a chosen period: for the whole history the date
    // is a tooltip.
    const average = averageKeyOfItem(key);
    const since = average ? s.averages?.since?.[average] : undefined;
    const note =
      since === undefined
        ? undefined
        : {
            text: this._t("label.average_window", {
              date: formatSessionDate(since, this._timeDisplay),
            }),
            visible:
              this._config.average_period !== undefined &&
              this._config.average_period !== "total",
          };
    return this._tile(
      this._t(def.labelKey),
      `${v.text}${v.unit ? ` ${v.unit}` : ""}`,
      this._miId(s, def.entityKey),
      this._config.show_tile_icons === true ? def.icon(s) : undefined,
      "tile",
      note,
    );
  }

  /** A tile for a custom sensor: Home Assistant's formatted value, with the
   * entry's name and icon. A missing/unavailable/unknown entity has no value:
   * the row is dashed when asked for that and hidden otherwise; text states and
   * a real 0 are shown. */
  private _customTile(
    s: SaunaState,
    entry: CustomTile,
    choice: EmptyMode | undefined,
    fallback: EmptyFallback,
  ): TemplateResult | typeof nothing {
    const st = visibleEntityState(this.hass, entry.entity);
    if (!st) {
      const out = this._emptyOutcome(choice, fallback, s);
      if (out.kind !== "dash") return nothing;
      return this._dashTile(
        entityDisplayName(this.hass, entry),
        entry.entity,
        this._config.show_tile_icons === true
          ? entityIcon(this.hass, entry)
          : entry.icon,
        "tile custom",
      );
    }
    // With tile icons on, everyone gets one; off, a custom sensor keeps only
    // an icon it was explicitly given.
    const icon =
      this._config.show_tile_icons === true
        ? entityIcon(this.hass, entry, st)
        : entry.icon;
    return this._tile(
      entityDisplayName(this.hass, entry),
      formatEntityState(this.hass, st),
      entry.entity,
      icon,
      "tile custom",
    );
  }

  /** The one no-value rule for tiles and slots: the row's own choice, else the
   * list's fallback. A catalog item shows its alternative when that has a
   * value; the fallback that tries one hides when there is none, every other
   * mode dashes. A custom sensor has no alternative to offer. */
  private _emptyOutcome(
    choice: EmptyMode | undefined,
    fallback: EmptyFallback,
    s: SaunaState,
    key?: BadgeItemKey,
  ): EmptyOutcome {
    // Resolve the alternative (and whether it has a value) only for a catalog
    // row, so a custom sensor never computes the display state for nothing.
    let alt: BadgeItemKey | undefined;
    if (key !== undefined) {
      const ds = this._displayState(s);
      const candidate = BADGE_ITEMS[key].alternative?.(ds);
      if (
        candidate !== undefined &&
        BADGE_ITEMS[candidate].value(ds, this._t) !== null
      ) {
        alt = candidate;
      }
    }
    // The same mapping the editor's selector uses, so they cannot disagree.
    const mode = choice ?? emptyModeFor(fallback, alt !== undefined);
    if (mode === "hide") return { kind: "hide" };
    if (mode === "alternative" && alt !== undefined) {
      return { kind: "alternative", key: alt };
    }
    return { kind: "dash" };
  }

  /** A catalog tile, or what the row does instead when it has no value: its
   * alternative item, a dash under the same name, or nothing. */
  private _catalogTile(
    s: SaunaState,
    key: BadgeItemKey,
    choice: EmptyMode | undefined,
    fallback: EmptyFallback,
  ): TemplateResult | typeof nothing {
    const def = BADGE_ITEMS[key];
    const ds = this._displayState(s);
    if (def.value(ds, this._t)) return this._itemTile(s, key);
    const out = this._emptyOutcome(choice, fallback, s, key);
    if (out.kind === "hide") return nothing;
    if (out.kind === "alternative") return this._itemTile(s, out.key);
    return this._dashTile(
      this._t(def.labelKey),
      this._miId(s, def.entityKey),
      this._config.show_tile_icons === true ? def.icon(ds) : undefined,
    );
  }

  /** A row with nothing to show, as a dash under its normal name. A screen
   * reader hears that the value is unavailable, not just the character. */
  private _dashTile(
    label: string,
    entityId?: string,
    icon?: string | TemplateResult,
    className = "tile",
  ): TemplateResult | typeof nothing {
    return this._tile(label, "—", entityId, icon, className, {
      text: this._t("common.unavailable"),
      visible: false,
    });
  }

  /** One configured entry: a catalog key (plain or with an empty choice) or a
   * custom sensor. `fallback` is what an entry without its own choice does
   * when it has no value. */
  private _entryTile(
    s: SaunaState,
    entry: unknown,
    fallback: EmptyFallback,
  ): TemplateResult | typeof nothing {
    const parsed = tileEntry(entry);
    if (!parsed) return nothing;
    if (isCatalogTile(parsed)) {
      return isBadgeItemKey(parsed.item)
        ? this._catalogTile(s, parsed.item, parsed.empty, fallback)
        : nothing;
    }
    if (typeof parsed === "string") {
      return isBadgeItemKey(parsed)
        ? this._catalogTile(s, parsed, undefined, fallback)
        : nothing;
    }
    return this._customTile(s, parsed, parsed.empty, fallback);
  }

  // ---- month table ----

  /** Follow the rendered table element and re-measure when its text or its
   * width changes. The observer, the last width and the signature all belong
   * to that element: when Lit replaces it (table off and on, no rows for a
   * while, a layout switch, show_main), the old one is released first. */
  private _maybeMeasureMonth(): void {
    const wrap =
      this._config.table === true
        ? this.renderRoot.querySelector<HTMLElement>(".month-wrap")
        : undefined;
    if (wrap !== this._observedMonth) {
      this._monthResize?.disconnect();
      this._monthResize = undefined;
      this._observedMonth = wrap ?? undefined;
      this._monthLastWidth = undefined;
      this._monthSig = undefined;
      if (wrap && typeof ResizeObserver !== "undefined") {
        this._monthResize = new ResizeObserver((entries) => {
          const width = Math.round(entries[0]?.contentRect.width ?? 0);
          // Only a width change can change the answer: a mode change (which
          // changes the height) cannot start a loop.
          if (width === this._monthLastWidth) return;
          this._monthLastWidth = width;
          this._measureMonthTable();
        });
        this._monthResize.observe(wrap);
      }
    }
    if (!wrap) return;
    // The signature is the text actually shown (headers, month names, cells),
    // so any setting that changes it (currency, decimals, language, columns,
    // values) triggers a new measurement.
    const sig = wrap.textContent ?? "";
    if (sig === this._monthSig) return;
    this._monthSig = sig;
    this._measureMonthTable();
  }

  /**
   * Show the table when this table fits, the month list otherwise. The answer
   * is always computed from the table layout (the class is removed while
   * measuring), never from the current mode, so it cannot oscillate at one
   * width.
   */
  private _measureMonthTable(): void {
    const wrap = this.renderRoot.querySelector<HTMLElement>(".month-wrap");
    const table = wrap?.querySelector("table.month-table");
    if (!wrap || !table) return;
    const wasNarrow = wrap.classList.contains("narrow");
    wrap.classList.remove("narrow");
    const fits = table.scrollWidth <= wrap.clientWidth;
    if (!fits) wrap.classList.add("narrow");
    if (!fits !== wasNarrow) this._monthNarrow = !fits;
  }

  /** The month-by-month table, when enabled and it has rows. */
  private _monthTableBlock(): TemplateResult | typeof nothing {
    if (this._config.table !== true) return nothing;
    const all = this._monthTable.rows;
    const lang = this._formatLang;
    const columns = monthTableColumns(this._config).filter((c) =>
      all.some((r) => r.values[c] !== undefined),
    );
    if (!columns.length) return nothing;
    // A month with data only in hidden columns would be an empty row.
    const rows = all.filter((r) =>
      columns.some((c) => r.values[c] !== undefined),
    );
    const timeZone = this.hass?.config?.time_zone;
    const period: MonthTablePeriod = this._config.table_period ?? "month";
    // Explicit roles: the narrow layout sets display: block, which drops the
    // implicit table roles in the browser, so every part names its role.
    return html`<div class="month-wrap ${this._monthNarrow ? "narrow" : ""}">
      <table class="month-table" role="table">
        <caption>
          ${this._t(
            period === "week"
              ? "month_table.caption_week"
              : "month_table.caption",
          )}
        </caption>
        <thead role="rowgroup">
          <tr role="row">
            <th scope="col" role="columnheader">
              ${this._t(
                period === "week" ? "month_table.week" : "month_table.month",
              )}
            </th>
            ${columns.map(
              (c) =>
                html`<th scope="col" role="columnheader">
                  ${this._t(`month_table.${c}`)}
                </th>`,
            )}
          </tr>
        </thead>
        <tbody role="rowgroup">
          ${rows.map(
            (r) =>
              html`<tr role="row">
                <th scope="row" role="rowheader">
                  ${this._periodLabel(r.start, period, timeZone, lang)}
                  ${r.partial
                    ? html`<span class="partial"
                        >${this._t("month_table.partial")}</span
                      >`
                    : nothing}
                </th>
                ${columns.map((c) => {
                  const text = this._monthCell(
                    c,
                    r.values[c],
                    r.partial,
                    period,
                  );
                  return html`<td
                    role="cell"
                    data-label=${text === undefined
                      ? nothing
                      : this._t(`month_table.${c}`)}
                  >
                    ${text ?? nothing}
                    ${text !== undefined && r.since?.[c] !== undefined
                      ? html`<span class="since"
                          >${this._t("label.average_window", {
                            date: formatSessionDate(
                              r.since[c],
                              this._timeDisplay,
                            ),
                          })}</span
                        >`
                      : nothing}
                  </td>`;
                })}
              </tr>`,
          )}
        </tbody>
      </table>
    </div>`;
  }

  /** The period's name (month and year, or the day a week starts with its
   * month and year) in Home Assistant's time zone (the browser's when it is not
   * valid), in the card's language. */
  private _periodLabel(
    start: number,
    period: MonthTablePeriod,
    timeZone: string | undefined,
    lang: FormatLang,
  ): string {
    return new Intl.DateTimeFormat(formatLocale(this.hass, lang), {
      ...(period === "week" ? { day: "numeric" as const } : {}),
      month: "short",
      year: "numeric",
      timeZone: validTimeZone(timeZone),
    }).format(new Date(start));
  }

  /** One cell as its tile would show it, or undefined when there is no
   * value. The current period's cost is labelled with its own source. */
  private _monthCell(
    col: MonthColumnKey,
    v: number | undefined,
    current: boolean,
    period: MonthTablePeriod,
  ): string | undefined {
    return formatMonthValue(col, v, {
      lang: this._lang,
      tr: this._t,
      number: this._numberDisplay,
      cost: monthCostOptions(
        this.hass,
        this._config,
        this._formatLang,
        current,
        period,
      ),
    });
  }

  /** A tile grid for a configured, ordered list of entries (per layout).
   * `fallback` is what a row without its own empty choice does when it has no
   * value: the default list hides, a list the user wrote dashes. */
  private _tilesRow(
    s: SaunaState,
    entries: readonly unknown[],
    fallback: EmptyFallback,
  ): TemplateResult | typeof nothing {
    // Build the tiles first and drop the container entirely when every
    // configured entry is absent, so we never render an empty grid.
    const tiles = entries
      .map((e) => this._entryTile(s, e, fallback))
      .filter((tile) => tile !== nothing);
    if (!tiles.length) return nothing;
    return html`<div class="tiles">${tiles}</div>`;
  }

  // The progress bar and ETA line are always rendered (the bar empty, the ETA
  // blank) so starting/stopping a session doesn't reflow the card height — only
  // their contents change, never the layout. Reserving the space avoids the
  // "jump" when the heating block appears.
  private _heatProgress(s: SaunaState, progress: number): TemplateResult {
    const heating = s.status === "heating";
    const width = heating ? (progress * 100).toFixed(0) : "0";
    const readyAt = heating ? this._forecastReadyAt(s, Date.now()) : undefined;
    const showEta = readyAt !== undefined;
    // A start failure / "can't start" notice takes over the reserved ETA slot,
    // so a blocked start shows here instead of silently blinking off.
    const notice = this._startNotice();
    const etaClass = notice ? `eta ${notice.kind}` : "eta";
    const etaShown = notice || showEta;
    return html`<div class="progress" aria-hidden=${heating ? "false" : "true"}>
        <i style=${`width:${width}%`}></i>
      </div>
      <div
        class=${etaClass}
        role=${notice ? "alert" : nothing}
        aria-hidden=${etaShown ? "false" : "true"}
      >
        ${notice
          ? this._t(notice.key)
          : readyAt !== undefined
            ? html`${this._t("label.ready_at")} ${this._timeLabel(readyAt)}`
            : html`&nbsp;`}
      </div>`;
  }

  /**
   * Start failure / "can't start" notice as a standalone banner, for the hero
   * and compact layouts which have no progress-slot to host it.
   */
  private _notices(): TemplateResult | typeof nothing {
    const notice = this._startNotice();
    if (!notice) return nothing;
    const cls = notice.kind === "warn" ? "warn caution" : "warn";
    return html`<div class=${cls} role="alert">
      <ha-icon icon="mdi:alert"></ha-icon>${this._t(notice.key)}
    </div>`;
  }

  // ---- temperature graph (heatup / cooldown) ----

  /** The open graph phase, gated by the per-phase config flags. */
  private _graphPhaseFor(s: SaunaState): "heatup" | "cooldown" | null {
    // No main area, no graph: this also stops the recorder backfill below.
    if (!this._showMain) return null;
    const phase = graphPhase(
      s.status,
      s.currentTemp,
      s.targetTemp,
      this._cooldownAnchor,
    );
    if (phase === "heatup" && this._config.show_heatup_graph === false) {
      return null;
    }
    if (phase === "cooldown" && this._config.show_cooldown_graph === false) {
      return null;
    }
    return phase;
  }

  /**
   * A hand-rolled SVG sparkline of the temperature over the open window — rising
   * toward the target (heatup) or falling toward the baseline (cooldown). Returns
   * `nothing` when no window is open or there aren't yet enough samples, so the
   * caller falls back to the normal temperature display (region-swap, no graph
   * = no change). Colours come entirely from theme variables.
   */
  private _tempGraph(s: SaunaState): TemplateResult | typeof nothing {
    const phase = this._graphPhaseFor(s);
    if (!phase) return nothing;
    const samples =
      phase === "heatup" ? this._heatup.points : this._cooldown.points;
    if (samples.length < 2) return nothing;
    const ref =
      phase === "heatup" ? s.targetTemp : this._cooldownAnchor?.baselineTemp;
    if (ref === undefined) return nothing;

    const W = 300;
    const H = 80;
    const PAD = { t: 10, r: 10, b: 8, l: 10 };
    const iW = W - PAD.l - PAD.r;
    const iH = H - PAD.t - PAD.b;

    const now = Date.now();
    const start = phase === "heatup" ? this._sessionStart.start : undefined;
    // The shared estimate decides on its own: the learned sensor gives a
    // ready time even when the start is unknown, and the axis keeps the
    // first-sample reserve below for that case.
    const readyAt =
      phase === "heatup" && this._config.show_heatup_forecast !== false
        ? this._forecastReadyAt(s, now)
        : undefined;
    // Axis: for the heat-up, from the session start (or the first sample the
    // card saw when the start is unknown) to the ready time, rounded up to
    // 5 minutes and never below now + 5. Without a forecast it ends at now.
    const tMin = phase === "heatup" ? (start ?? samples[0].t) : samples[0].t;
    const tMax =
      readyAt !== undefined
        ? Math.max(
            now + 5 * 60000,
            Math.ceil(readyAt / (5 * 60000)) * 5 * 60000,
          )
        : Math.max(now, samples[samples.length - 1].t);
    // Samples left of the axis start (history fetched before the start was
    // known) would draw off the left edge; drop them.
    const shown = samples.filter((p) => p.t >= tMin);
    if (shown.length < 2) return nothing;

    const temps = shown.map((p) => p.temp);
    const lo = Math.min(ref, ...temps);
    const hi = Math.max(ref, ...temps);
    const padY = Math.max(2, (hi - lo) * 0.12);
    const yMin = lo - padY;
    const yMax = hi + padY;

    const dt = tMax - tMin || 1;
    const dy = yMax - yMin || 1;
    const x = (t: number): number => PAD.l + ((t - tMin) / dt) * iW;
    const y = (temp: number): number => PAD.t + (1 - (temp - yMin) / dy) * iH;

    const baseY = (H - PAD.b).toFixed(1);
    const ptsOf = (arr: readonly TempSample[]): string =>
      arr.map((p) => `${x(p.t).toFixed(1)},${y(p.temp).toFixed(1)}`).join(" ");
    const areaOf = (arr: readonly TempSample[]): string =>
      `${x(arr[0].t).toFixed(1)},${baseY} ${ptsOf(arr)} ` +
      `${x(arr[arr.length - 1].t).toFixed(1)},${baseY}`;
    const refY = y(ref).toFixed(1);
    const last = shown[shown.length - 1];
    const cur = s.currentTemp ?? last.temp;
    const cd = phase === "cooldown" ? "cooldown" : "";

    // Two-tone "session" arc: when the cooldown includes the heatup, split the
    // curve at its peak — the rising part in the heat colour, the falling part in
    // the cooldown colour.
    let peakIdx = 0;
    for (let i = 1; i < shown.length; i++) {
      if (shown[i].temp > shown[peakIdx].temp) peakIdx = i;
    }
    const twoTone =
      phase === "cooldown" &&
      this._config.cooldown_include_heatup !== false &&
      peakIdx > 0 &&
      peakIdx < shown.length - 1;

    const dot = svg`<circle
      class="graph-dot ${cd}"
      cx=${x(last.t).toFixed(1)}
      cy=${y(last.temp).toFixed(1)}
      r="2.5"
      vector-effect="non-scaling-stroke"
    ></circle>`;
    const refLine = svg`<line
      class="graph-ref ${cd}"
      x1=${PAD.l}
      y1=${refY}
      x2=${PAD.l + iW}
      y2=${refY}
      vector-effect="non-scaling-stroke"
    ></line>`;
    // Where the sauna is now, and (with a forecast) a dashed straight line to
    // the ready time at the target. Only the heat-up gets a forecast.
    const nowX = x(now).toFixed(1);
    const nowLine =
      phase === "heatup"
        ? svg`<line
            class="graph-now"
            x1=${nowX}
            y1=${PAD.t}
            x2=${nowX}
            y2=${H - PAD.b}
            vector-effect="non-scaling-stroke"
          ></line>`
        : nothing;
    const forecast =
      readyAt !== undefined && readyAt > now
        ? svg`<line
            class="graph-forecast"
            x1=${x(now).toFixed(1)}
            y1=${y(cur).toFixed(1)}
            x2=${x(readyAt).toFixed(1)}
            y2=${y(ref).toFixed(1)}
            vector-effect="non-scaling-stroke"
          ></line>`
        : nothing;

    let body: SVGTemplateResult;
    if (twoTone) {
      const rising = shown.slice(0, peakIdx + 1);
      const falling = shown.slice(peakIdx);
      body = svg`
        <polygon class="graph-area" points=${areaOf(rising)}></polygon>
        <polygon class="graph-area cooldown" points=${areaOf(falling)}></polygon>
        ${refLine}
        <polyline class="graph-line" points=${ptsOf(rising)} vector-effect="non-scaling-stroke"></polyline>
        <polyline class="graph-line cooldown" points=${ptsOf(falling)} vector-effect="non-scaling-stroke"></polyline>
        ${dot}`;
    } else {
      body = svg`
        <polygon class="graph-area ${cd}" points=${areaOf(shown)}></polygon>
        ${refLine}
        ${forecast}
        <polyline class="graph-line ${cd}" points=${ptsOf(shown)} vector-effect="non-scaling-stroke"></polyline>
        ${nowLine}
        ${dot}`;
    }

    // Clock-time labels. Heat-up: start, now and ready; the now label sits
    // under the now marker and is left out when its box would touch a
    // neighbour (judged on the 300 px reference width). The rightmost label is
    // the ready time the forecast ends at, not the rounded axis end. Cooldown
    // keeps start / middle / end. Card locale.
    const fmtTime = (t: number): string => this._timeLabel(t);
    // Clock text is digits and a colon at 0.68rem: ~6.5 px each.
    const labelPx = (text: string): number => text.length * 6.5;
    const AXIS_W = 300;
    const GAP = 4;
    interface AxisLabel {
      text: string;
      /** Left edge of the text, in percent of the axis width. */
      pos: number;
      anchor: "start" | "mid" | "end";
    }
    const labels: AxisLabel[] = [];
    const endText =
      phase === "heatup"
        ? readyAt !== undefined
          ? fmtTime(readyAt)
          : fmtTime(now)
        : fmtTime(tMax);
    if (phase === "heatup") {
      const startText = fmtTime(tMin);
      const nowText = fmtTime(now);
      const nowPx = ((now - tMin) / (tMax - tMin)) * AXIS_W;
      // The ready label sits where its time lies on the axis (the axis end is
      // rounded up, so it is not at the right edge), kept inside the graph.
      const endHalf = labelPx(endText) / 2;
      const endPx =
        readyAt !== undefined
          ? Math.min(
              AXIS_W - endHalf,
              Math.max(endHalf, ((readyAt - tMin) / (tMax - tMin)) * AXIS_W),
            )
          : AXIS_W - labelPx(endText);
      const collides =
        nowPx - labelPx(nowText) / 2 < labelPx(startText) + GAP ||
        nowPx + labelPx(nowText) / 2 > endPx - endHalf - GAP;
      labels.push({ text: startText, pos: 0, anchor: "start" });
      if (nowText !== startText && nowText !== endText && !collides) {
        labels.push({
          text: nowText,
          pos: (nowPx / AXIS_W) * 100,
          anchor: "mid",
        });
      }
      if (readyAt !== undefined) {
        labels.push({
          text: endText,
          pos: (endPx / AXIS_W) * 100,
          anchor: "mid",
        });
      } else if (endText !== startText) {
        labels.push({ text: endText, pos: 100, anchor: "end" });
      }
    } else {
      labels.push(
        { text: fmtTime(tMin), pos: 0, anchor: "start" },
        { text: fmtTime((tMin + tMax) / 2), pos: 50, anchor: "mid" },
        { text: fmtTime(tMax), pos: 100, anchor: "end" },
      );
    }
    const axis =
      tMax > tMin
        ? html`<div class="graph-axis" aria-hidden="true">
            ${labels.map(
              (l) =>
                html`<span
                  class=${l.anchor}
                  style=${`left:${l.pos.toFixed(1)}%`}
                  >${l.text}</span
                >`,
            )}
          </div>`
        : nothing;

    const ariaBase =
      phase === "heatup"
        ? this._t("graph.aria_heatup", {
            cur: this._roundTemp(cur),
            tgt: this._roundTemp(ref),
          })
        : this._t("graph.aria_cooldown", {
            cur: this._roundTemp(cur),
            base: this._roundTemp(ref),
          });
    const aria =
      readyAt !== undefined
        ? `${ariaBase} ${this._t("graph.aria_ready", { time: endText })}`
        : ariaBase;
    const captionKey = twoTone
      ? "graph.session"
      : phase === "heatup"
        ? "graph.heatup"
        : "graph.cooldown";

    return html`<figure class="graph ${cd}" role="img" aria-label=${aria}>
      <figcaption>
        ${this._t(captionKey)} · ${this._temp(cur)} → ${this._temp(ref)}
      </figcaption>
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${body}</svg>
      ${axis}
    </figure>`;
  }

  /** The graph when a window is open, else the layout's normal temp display. */
  private _heroOrGraph(
    s: SaunaState,
    fallback: TemplateResult,
  ): TemplateResult {
    const g = this._tempGraph(s);
    return g === nothing ? fallback : (g as TemplateResult);
  }

  /** The header row: the name and the status badge, or nothing without both. */
  private _head(s: SaunaState): TemplateResult | typeof nothing {
    if (!this._showTitle && !this._showStatus) return nothing;
    return html`<div class="head">
      ${this._showTitle
        ? html`<span class="title">${this._configName(s)}</span>`
        : nothing}
      ${this._showStatus ? this._statusBadge(s) : nothing}
    </div>`;
  }

  // ---- layout: status-dashboard (default) ----

  private _renderDashboard(s: SaunaState): TemplateResult {
    const progress =
      s.currentTemp !== undefined && s.targetTemp && s.targetTemp > 0
        ? Math.max(0, Math.min(1, s.currentTemp / s.targetTemp))
        : 0;
    return html`<ha-card>
      ${this._head(s)}
      <div class="body">
        ${this._showMain
          ? html`${this._heroOrGraph(
              s,
              html`<div class="hero">
                ${this._curBlock(s)}
                <div class="tgt">
                  <span>${this._t("label.target_temperature")}</span>
                  ${this._targetControl(s)}
                </div>
              </div>`,
            )}
            ${this._heatProgress(s, progress)} ${this._doorWarning(s)}`
          : nothing}
        ${this._tilesRow(
          s,
          this._config.dashboard_tiles ?? DEFAULT_DASHBOARD_TILES,
          // The default list tries an item's alternative and hides the rest;
          // a list the user wrote dashes instead.
          fallbackFor(this._config.dashboard_tiles !== undefined),
        )}
        ${this._monthTableBlock()}
        ${this._showMain
          ? html`${this._presetChipsIf(s)} ${this._chips(s)}
            ${this._preheatIf(s)} ${this._ctaIf(s)}`
          : nothing}
      </div>
    </ha-card>`;
  }

  // ---- layout: thermostat-hero ----

  private _renderHero(s: SaunaState): TemplateResult {
    // 270° gauge, rotated so the 90° gap sits at the bottom.
    const progress =
      s.currentTemp !== undefined && s.targetTemp && s.targetTemp > 0
        ? Math.max(0, Math.min(1, s.currentTemp / s.targetTemp))
        : 0;
    // r=100 → circumference ≈ 628.3; a 270° gauge shows 0.75 of it.
    const CIRC = 2 * Math.PI * 100;
    const ARC = CIRC * 0.75;
    const arcColor =
      s.status === "ready"
        ? "var(--success-color, #43a047)"
        : "var(--sauna-heat-color, #ff7a18)";
    return html`<ha-card>
      ${this._head(s)}
      <div class="body">
        ${this._showMain
          ? html`${this._heroOrGraph(
              s,
              html`<div class="dial">
                <svg viewBox="0 0 240 240">
                  <circle
                    class="track"
                    cx="120"
                    cy="120"
                    r="100"
                    stroke-dasharray="${ARC.toFixed(1)} ${CIRC.toFixed(1)}"
                    transform="rotate(135 120 120)"
                  />
                  <circle
                    cx="120"
                    cy="120"
                    r="100"
                    stroke=${arcColor}
                    stroke-dasharray="${(ARC * progress).toFixed(
                      1,
                    )} ${CIRC.toFixed(1)}"
                    transform="rotate(135 120 120)"
                  />
                </svg>
                <div class="center">
                  ${this._curBlock(s)}
                  <div class="tgt">
                    ${this._t("label.target_temperature")}
                    ${this._staticTarget(s, "")}
                  </div>
                </div>
              </div>`,
            )}
            ${this._doorWarning(s)} ${this._notices()}
            ${this._controls === "power+temp" && !this._controlsHidden(s)
              ? this._tempStepper(s)
              : nothing}`
          : nothing}
        ${this._tilesRow(s, this._config.hero_items ?? [], "alternative")}
        ${this._monthTableBlock()}
        ${this._showMain
          ? html`${this._presetChipsIf(s)} ${this._chips(s)}
            ${this._preheatIf(s)} ${this._ctaIf(s)}`
          : nothing}
      </div>
    </ha-card>`;
  }

  // ---- layout: compact ----

  /** Render one compact slot: an item, a custom sensor, the device name, or
   * nothing. `fallback` is what a row without its own empty choice does when
   * it has no value. */
  private _slot(
    s: SaunaState,
    value: TileEntry | undefined,
    fallback: EmptyFallback,
  ): TemplateResult | typeof nothing {
    const parsed = tileEntry(value);
    if (!parsed) return nothing;
    if (isCatalogTile(parsed)) {
      return isBadgeItemKey(parsed.item)
        ? this._catalogSlot(s, parsed.item, parsed.empty, fallback)
        : nothing;
    }
    if (typeof parsed === "string") {
      if (parsed === "none") return nothing;
      if (parsed === "name") {
        return html`<span class="cname">${this._configName(s)}</span>`;
      }
      return isBadgeItemKey(parsed)
        ? this._catalogSlot(s, parsed, undefined, fallback)
        : nothing;
    }
    return this._customSlot(s, parsed, parsed.empty, fallback);
  }

  /** One catalog item in a compact slot, with the tiles' no-value rule. */
  private _catalogSlot(
    s: SaunaState,
    key: BadgeItemKey,
    choice: EmptyMode | undefined,
    fallback: EmptyFallback,
  ): TemplateResult | typeof nothing {
    const def = BADGE_ITEMS[key];
    const ds = this._displayState(s);
    const v = def.value(ds, this._t);
    if (v) return this._slotValue(s, key, v.text, v.unit);
    const out = this._emptyOutcome(choice, fallback, s, key);
    if (out.kind === "hide") return nothing;
    if (out.kind === "alternative") {
      const altV = BADGE_ITEMS[out.key].value(ds, this._t)!;
      return this._slotValue(s, out.key, altV.text, altV.unit);
    }
    const inner = html`<ha-icon icon=${def.icon(ds)}></ha-icon>
      <span class="cval">—</span>
      <span class="sr">${this._t("common.unavailable")}</span>`;
    return this._readout(
      MI_TAG.span,
      "citem",
      this._miId(s, def.entityKey),
      this._t(def.labelKey),
      inner,
    );
  }

  private _slotValue(
    s: SaunaState,
    key: BadgeItemKey,
    text: string,
    unit?: string,
  ): TemplateResult {
    const def = BADGE_ITEMS[key];
    const cls = def.statusTinted ? `status-${displayStatus(s)}` : "";
    // Remote-off cue in compact: the status slot's icon becomes a lock.
    const icon =
      key === "status" && this._remoteBlocked(s) ? LOCK_ICON : def.icon(s);
    const inner = html`<ha-icon icon=${icon}></ha-icon>
      <span class="cval"
        >${text}${unit
          ? html`<span class="cunit">${unit}</span>`
          : nothing}</span
      >`;
    return this._readout(
      MI_TAG.span,
      `citem ${cls}`,
      this._miId(s, def.entityKey),
      this._t(def.labelKey),
      inner,
    );
  }

  /** A compact slot for a custom sensor, hidden while its entity is not
   * readable (or dashed, when the row asks for that). */
  private _customSlot(
    s: SaunaState,
    entry: CustomTile,
    choice: EmptyMode | undefined,
    fallback: EmptyFallback,
  ): TemplateResult | typeof nothing {
    const st = visibleEntityState(this.hass, entry.entity);
    if (!st) {
      const out = this._emptyOutcome(choice, fallback, s);
      if (out.kind !== "dash") return nothing;
      return this._readout(
        MI_TAG.span,
        "citem",
        entry.entity,
        entityDisplayName(this.hass, entry),
        html`${iconTemplate(entityIcon(this.hass, entry))}
          <span class="cval custom">—</span>
          <span class="sr">${this._t("common.unavailable")}</span>`,
      );
    }
    return this._readout(
      MI_TAG.span,
      "citem",
      entry.entity,
      entityDisplayName(this.hass, entry),
      html`${iconTemplate(entityIcon(this.hass, entry, st))}
        <span class="cval custom">${formatEntityState(this.hass, st)}</span>`,
    );
  }

  private _renderCompact(s: SaunaState): TemplateResult {
    // Merge over the defaults so a partial config (e.g. only `left`) still
    // fills the other slots rather than leaving them blank.
    const slots = { ...DEFAULT_COMPACT_SLOTS, ...this._config.compact_slots };
    // A slot the config sets follows the user-list rule; an untouched default
    // slot tries the alternative and hides the rest.
    const fallback = (pos: "left" | "mid" | "right"): EmptyFallback =>
      fallbackFor(this._config.compact_slots?.[pos] !== undefined);
    // The remote-off cue lives in the status slot; if the user removed status
    // from compact, surface the lock in the left slot so the cue isn't lost.
    const lockLeft =
      this._remoteBlocked(s) &&
      ![slots.left, slots.mid, slots.right]
        .map((e) => tileItemKey(e))
        .includes("status");
    const hideControls = this._controls === "none" || this._controlsHidden(s);
    return html`<ha-card>
      <div class="compact">
        <div class="cslot left">
          ${lockLeft
            ? html`<span class="citem"
                ><ha-icon icon=${LOCK_ICON}></ha-icon
              ></span>`
            : this._slot(s, slots.left, fallback("left"))}
        </div>
        <div class="cslot mid">
          ${this._slot(s, slots.mid, fallback("mid"))}
        </div>
        <div class="cslot right">
          ${this._slot(s, slots.right, fallback("right"))}
        </div>
      </div>
      ${hideControls
        ? nothing
        : html`<div class="ccontrols">
              ${this._controls === "power+temp"
                ? this._tempStepper(s)
                : nothing}
              ${this._cta(s)}
            </div>
            ${this._presetChipsIf(s)} ${this._controlChips(s)}
            ${this._preheatIf(s)}`}
      ${this._doorWarning(s)} ${this._notices()}
    </ha-card>`;
  }

  private _configName(s: SaunaState): string {
    if (this._config.name) return this._config.name;
    const dev = this.hass?.devices?.[s.deviceId];
    return dev?.name_by_user ?? dev?.name ?? this._t("card.name");
  }

  static override styles = css`
    :host {
      --sauna-heat-color: #ff7a18;
    }
    ha-card {
      padding: 16px;
      color: var(--primary-text-color);
    }
    .empty {
      padding: 8px;
      color: var(--secondary-text-color);
    }
    .head {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 12px;
    }
    .title {
      font-weight: 600;
      font-size: 1.05rem;
      /* Fill the header row so a long name uses the full width, and nothing is
         left over when the status badge is hidden. */
      flex: 1;
      min-width: 0;
    }
    .head .badge {
      margin-left: auto;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 0.8rem;
      font-weight: 600;
      padding: 4px 10px;
      border-radius: 999px;
      background: var(--secondary-background-color);
      color: var(--secondary-text-color);
    }
    .badge ha-icon {
      --mdc-icon-size: 16px;
    }
    .status-heating {
      color: var(--sauna-heat-color);
    }
    .status-ready {
      color: var(--success-color, #43a047);
    }
    .status-cooling {
      color: var(--info-color, #039be5);
    }
    .body {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .hero {
      display: flex;
      align-items: baseline;
      gap: 12px;
    }
    .hero .cur {
      font-size: 3rem;
      font-weight: 300;
      line-height: 1;
    }
    .hero .cur span {
      font-size: 1.2rem;
      color: var(--secondary-text-color);
      margin-left: 2px;
    }
    .tgt {
      display: flex;
      flex-direction: column;
      font-size: 0.8rem;
      color: var(--secondary-text-color);
    }
    .tgt b {
      color: var(--sauna-heat-color);
      font-size: 1rem;
    }
    .progress {
      height: 8px;
      border-radius: 999px;
      background: var(--divider-color);
      overflow: hidden;
    }
    .progress > i {
      display: block;
      height: 100%;
      background: var(--sauna-heat-color);
    }
    .eta {
      font-size: 0.8rem;
      color: var(--secondary-text-color);
      /* Reserve one line so the ETA appearing/disappearing never shifts layout. */
      min-height: 1.1em;
    }
    /* A start failure / "can't start" notice borrows the ETA slot; colour the
       text (the slot is plain text, not a filled banner) without reflowing. */
    .eta.error {
      color: var(--error-color, #db4437);
      font-weight: 600;
    }
    .eta.warn {
      color: var(--warning-color, #ffa600);
      font-weight: 600;
    }
    /* Heatup / cooldown temperature sparkline. Colours are theme variables only;
       a min-height keeps the region-swap from jumping when the graph appears. */
    .graph {
      margin: 0;
      padding: 0;
      width: 100%;
      min-height: 116px;
    }
    .graph figcaption {
      font-size: 0.8rem;
      color: var(--secondary-text-color);
      margin-bottom: 2px;
    }
    .graph svg {
      display: block;
      width: 100%;
      height: 80px;
      overflow: visible;
    }
    .graph-axis {
      position: relative;
      height: 1.1em;
      margin-top: 3px;
      font-size: 0.68rem;
      color: var(--secondary-text-color);
    }
    .graph-axis span {
      position: absolute;
      top: 0;
      white-space: nowrap;
    }
    .graph-axis span.mid {
      transform: translateX(-50%);
    }
    .graph-axis span.end {
      transform: translateX(-100%);
    }
    .graph-area {
      fill: var(--sauna-heat-color);
      opacity: 0.12;
      stroke: none;
    }
    .graph-area.cooldown {
      fill: var(--info-color, #039be5);
    }
    .graph-line {
      fill: none;
      stroke: var(--sauna-heat-color);
      stroke-width: 2;
      stroke-linejoin: round;
      stroke-linecap: round;
    }
    .graph-line.cooldown {
      stroke: var(--info-color, #039be5);
    }
    .graph-ref {
      stroke: var(--sauna-heat-color);
      stroke-width: 1;
      stroke-dasharray: 4 3;
      opacity: 0.45;
    }
    .graph-ref.cooldown {
      stroke: var(--secondary-text-color);
    }
    .graph-forecast {
      stroke: var(--sauna-heat-color);
      stroke-width: 2;
      stroke-dasharray: 3 3;
      stroke-linecap: round;
      opacity: 0.7;
    }
    .graph-now {
      stroke: var(--secondary-text-color);
      stroke-width: 1;
      stroke-dasharray: 2 3;
      opacity: 0.5;
    }
    .graph-dot {
      fill: var(--sauna-heat-color);
      stroke: var(--card-background-color, #fff);
      stroke-width: 1;
    }
    .graph-dot.cooldown {
      fill: var(--info-color, #039be5);
    }
    .warn {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 11px;
      border-radius: 10px;
      font-size: 0.85rem;
      font-weight: 600;
      /* --text-primary-color is HA's "text on a coloured background" var
         (defaults to white), distinct from --primary-text-color (body text). */
      color: var(--text-primary-color, #fff);
      background: var(--error-color, #db4437);
    }
    /* Proactive "can't start" banner (hero/compact) reads as a caution, not a
       hard error, so it uses the warning colour. */
    .warn.caution {
      background: var(--warning-color, #ffa600);
    }
    .tiles {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 8px;
    }
    .tile {
      background: var(--secondary-background-color);
      border-radius: 12px;
      padding: 10px;
    }
    .tile .k {
      display: flex;
      align-items: center;
      gap: 4px;
      min-width: 0;
      /* Same key-line height with or without an icon, so a mixed row lines up. */
      min-height: 16px;
      font-size: 0.7rem;
      color: var(--secondary-text-color);
    }
    .tile .v {
      font-size: 1.05rem;
      font-weight: 600;
      margin-top: 2px;
    }
    .tile .note {
      font-size: 0.7rem;
      color: var(--secondary-text-color);
      margin-top: 2px;
    }
    /* Read by screen readers, not shown. */
    .sr {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
      white-space: nowrap;
    }
    /* Long names or values wrap instead of blowing the box open. */
    .tile .k span,
    .tile .v {
      overflow-wrap: anywhere;
    }
    /* One size and placement for catalog and custom icons alike. */
    .tile .k ha-icon,
    .tile .k ha-state-icon {
      --mdc-icon-size: 16px;
      width: 16px;
      height: 16px;
      flex: none;
    }
    /* Read-only displays that open HA's more-info dialog on tap/Enter. State is
       carried in aria-label/title, never colour alone (a11y); the affordance is
       a subtle hover plus a keyboard focus ring. */
    .mi {
      cursor: pointer;
    }
    .mi:hover {
      opacity: 0.85;
    }
    .mi:focus-visible {
      outline: 2px solid var(--primary-color);
      outline-offset: 2px;
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 0.8rem;
      font-weight: 550;
      padding: 6px 11px;
      border-radius: 999px;
      border: 1px solid var(--divider-color);
      color: var(--secondary-text-color);
    }
    .chip.on {
      color: var(--primary-text-color);
      border-color: var(--sauna-heat-color);
      /* Inset shadow over the 1px border reads as a ~2px ring without the
         layout shift a 2px border would cause when toggling on/off. */
      box-shadow: inset 0 0 0 1px var(--sauna-heat-color);
      background: var(--secondary-background-color);
    }
    .chip.on ha-icon {
      color: var(--sauna-heat-color);
    }
    .chip {
      cursor: pointer;
      font-family: inherit;
      background: transparent;
      appearance: none;
      -webkit-appearance: none;
    }
    .chip:disabled {
      cursor: default;
      opacity: 0.5;
    }
    .stepper {
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    /* Applies both inside the stepper and to the static target value shown when
       the temperature control is disabled (_targetControl). */
    .tval {
      font-weight: 650;
      color: var(--sauna-heat-color);
      min-width: 2.6em;
      text-align: center;
    }
    .step {
      width: 30px;
      height: 30px;
      border-radius: 50%;
      border: 1px solid var(--divider-color);
      background: var(--secondary-background-color);
      color: var(--primary-text-color);
      font-size: 1.1rem;
      line-height: 1;
      cursor: pointer;
      appearance: none;
      -webkit-appearance: none;
    }
    .step:disabled {
      opacity: 0.4;
      cursor: default;
    }
    .cta {
      display: flex;
      gap: 8px;
      margin-top: 4px;
      /* The start button's cost layout adapts to the button width below. */
      container-type: inline-size;
    }
    .btn {
      flex: 1;
      padding: 11px;
      border-radius: 12px;
      font-weight: 600;
      font-size: 0.85rem;
      font-family: inherit;
      appearance: none;
      -webkit-appearance: none;
      border: 1px solid var(--divider-color);
      background: var(--secondary-background-color);
      color: var(--primary-text-color);
      cursor: pointer;
    }
    .btn.primary {
      background: var(--sauna-heat-color);
      border: none;
      color: var(--text-primary-color, #fff);
    }
    .btn:disabled {
      opacity: 0.5;
      cursor: default;
    }
    /* Start button with the cost of starting now. The free width is split
       5:2:5: a sixth between the label and the amount (half of the old
       space-evenly third), five twelfths on each side, so the two stay centred
       together. It wraps instead of overflowing on a narrow card, and never
       puts the label and amount closer than 8 px on one line. */
    .btn.with-cost {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 2px 0;
      text-align: center;
    }
    .btn.with-cost::before,
    .btn.with-cost::after {
      content: "";
      flex: 5 1 0;
    }
    .btn.with-cost .cta-gap {
      flex: 2 1 0;
      min-width: 8px;
    }
    .btn.with-cost span {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .btn .cost {
      font-variant-numeric: tabular-nums;
      font-weight: 500;
    }
    /* Narrow button: the amount no longer fits beside the label, so put it on
       its own full-width line and centre every line. The 5:2:5 split above is
       untouched wherever the button is wide enough for one line. */
    @container (max-width: 200px) {
      .btn.with-cost {
        justify-content: center;
      }
      .btn.with-cost::before,
      .btn.with-cost::after,
      .btn.with-cost .cta-gap {
        display: none;
      }
      .btn.with-cost .cost {
        flex-basis: 100%;
        text-align: center;
      }
    }
    .chip ha-icon {
      --mdc-icon-size: 18px;
    }
    .preheat {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 10px 12px;
      border: 1px solid var(--divider-color);
      border-radius: 12px;
    }
    .preheat-head {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 0.8rem;
      font-weight: 600;
      color: var(--secondary-text-color);
    }
    .preheat-head ha-icon {
      --mdc-icon-size: 18px;
    }
    .preheat-info {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      font-size: 0.85rem;
    }
    .preheat-info .btn {
      flex: 0 0 auto;
      padding: 6px 12px;
    }
    /* Cancel sits at the right end of the preheat row. */
    .preheat-info .btn.cancel {
      margin-left: auto;
    }
    .preheat-cal {
      color: var(--secondary-text-color);
      font-style: italic;
    }
    .preheat-info input[type="datetime-local"] {
      flex: 1;
      min-width: 0;
      font-family: inherit;
      font-size: 0.85rem;
      padding: 8px 10px;
      border-radius: 10px;
      border: 1px solid var(--divider-color);
      background: var(--secondary-background-color);
      color: var(--primary-text-color);
      color-scheme: light dark;
    }
    .dial {
      position: relative;
      width: 220px;
      height: 220px;
      /* Centred horizontally; vertical rhythm comes from the .body flex gap. */
      margin: 0 auto;
    }
    .dial svg {
      width: 100%;
      height: 100%;
    }
    .dial circle {
      fill: none;
      stroke-width: 14;
      stroke-linecap: round;
    }
    .dial .track {
      stroke: var(--divider-color);
    }
    .dial .center {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
    }
    .dial .cur {
      font-size: 2.6rem;
      font-weight: 300;
    }
    .dial .cur span {
      font-size: 1rem;
      color: var(--secondary-text-color);
    }
    .dial .tgt {
      flex-direction: row;
      gap: 5px;
      margin-top: 4px;
    }
    .compact {
      display: flex;
      align-items: center;
      gap: 14px;
    }
    .cslot {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .cslot.mid {
      flex: 1;
      justify-content: center;
    }
    .cslot.right {
      margin-left: auto;
    }
    .cname {
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .citem {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      color: var(--secondary-text-color);
    }
    .citem ha-icon {
      --mdc-icon-size: 24px;
    }
    .citem .cval {
      font-weight: 600;
      font-size: 1.1rem;
      color: var(--primary-text-color);
    }
    /* Status tint colours the whole compact slot (icon + value). Set on the
       container itself — the .status-heating/.status-ready utility classes share
       specificity with .citem and lose to it (defined later), so the slot would
       otherwise read grey mid-session. These two rules are more specific and win. */
    .citem.status-heating {
      color: var(--sauna-heat-color);
    }
    .citem.status-ready {
      color: var(--success-color, #43a047);
    }
    .citem.status-cooling {
      color: var(--info-color, #039be5);
    }
    .citem.status-heating .cval,
    .citem.status-ready .cval,
    .citem.status-cooling .cval {
      color: inherit;
    }
    .cunit {
      font-size: 0.66em;
      color: var(--secondary-text-color);
      margin-left: 1px;
    }
    /* A custom sensor's value can be any length: clip it, don't stretch. */
    .cval.custom {
      max-width: 16ch;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .ccontrols {
      display: flex;
      align-items: center;
      gap: 12px;
      margin-top: 10px;
    }
    .ccontrols .cta {
      flex: 1;
      margin-top: 0;
    }
    /* Breathing room between the stepper/CTA row and the control chips below. */
    .ccontrols + .chips {
      margin-top: 8px;
    }
    /* Month-by-month table */
    .month-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.78rem;
    }
    .month-table caption {
      text-align: left;
      font-weight: 600;
      font-size: 0.8rem;
      color: var(--secondary-text-color);
      padding-bottom: 6px;
    }
    .month-table th,
    .month-table td {
      padding: 5px;
      text-align: right;
    }
    /* Headers may wrap (a long word must not widen the table); numbers and
       the month may not. */
    .month-table th {
      white-space: normal;
    }
    .month-table td,
    .month-table tbody th {
      white-space: nowrap;
    }
    .month-table thead th {
      color: var(--secondary-text-color);
      font-weight: 600;
      border-bottom: 1px solid var(--divider-color);
    }
    .month-table thead th:first-child,
    .month-table tbody th {
      text-align: left;
    }
    .month-table tbody th {
      font-weight: 600;
    }
    .month-table tbody tr + tr th,
    .month-table tbody tr + tr td {
      border-top: 1px solid var(--divider-color);
    }
    /* Where a column's statistics begin inside the period: below the value,
       so the column keeps its width. */
    .month-table .since {
      display: block;
      font-weight: 400;
      font-size: 0.85em;
      color: var(--secondary-text-color);
    }
    .month-table .partial {
      font-weight: 400;
      color: var(--secondary-text-color);
      font-size: 0.9em;
    }
    /* The first column starts and the last ends with the card content. */
    .month-table th:first-child,
    .month-table td:first-child {
      padding-left: 0;
    }
    .month-table th:last-child,
    .month-table td:last-child {
      padding-right: 0;
    }
    /* Too narrow for this table (decided by measuring it): the months become
       blocks of value pairs that flow and wrap between pairs. The header row
       is only visually hidden, so the table semantics stay. */
    .month-wrap.narrow .month-table thead {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
      white-space: nowrap;
    }
    .month-wrap.narrow .month-table,
    .month-wrap.narrow .month-table tbody,
    .month-wrap.narrow .month-table tr,
    .month-wrap.narrow .month-table th,
    .month-wrap.narrow .month-table td {
      display: block;
    }
    .month-wrap.narrow .month-table caption {
      display: block;
    }
    .month-wrap.narrow .month-table tr {
      padding: 6px 0;
    }
    .month-wrap.narrow .month-table tbody tr + tr {
      border-top: 1px solid var(--divider-color);
    }
    .month-wrap.narrow .month-table tbody tr + tr th,
    .month-wrap.narrow .month-table tbody tr + tr td {
      border-top: none;
    }
    .month-wrap.narrow .month-table td {
      display: inline-block;
      padding: 2px 10px 2px 0;
      text-align: left;
      white-space: normal;
    }
    /* Empty cells are not shown at all, and the label sticks to its value. */
    .month-wrap.narrow .month-table td:empty {
      display: none;
    }
    .month-wrap.narrow .month-table td[data-label]::before {
      content: attr(data-label) ": ";
      color: var(--secondary-text-color);
    }
    .month-wrap.narrow .month-table td .cellv {
      white-space: nowrap;
    }
    @media (prefers-reduced-motion: reduce) {
      .progress > i {
        transition: none;
      }
    }
  `;
}

if (!customElements.get("sauna-card")) {
  customElements.define("sauna-card", SaunaCard);
}

declare global {
  interface HTMLElementTagNameMap {
    "sauna-card": SaunaCard;
  }
}
