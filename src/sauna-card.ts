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
  CustomTile,
  TileEntry,
} from "./types";
import {
  graphPhase,
  cooldownAnchorOnStop,
  isCooldownExpired,
  mergeHistory,
  HEATUP_WINDOW_MS,
  COOLDOWN_SAMPLE_INTERVAL_MS,
  COOLDOWN_MAX_MS,
  type TempSample,
  type CooldownAnchor,
} from "./graph-phase";
import { fetchHistory, fetchLastSession } from "./utils/history";
import { fromCelsius, hassTempUnit, toCelsius } from "./utils/temperature";
import { CostsController, costKeyOfItem, withCosts } from "./utils/costs";
import {
  entityDisplayName,
  entityIcon,
  formatEntityState,
  iconTemplate,
  isCustomTile,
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
import { pickIntegration } from "./adapter-registry";
import {
  STATUS_ICON,
  STATUS_KEY,
  BADGE_ITEMS,
  formatSessionDate,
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

// Cooldown baseline (°C, ≈ room temperature) used when neither an explicit
// cooldown_target_temp nor a captured ambient (session-start) temperature is
// available — notably after a page reload, where the runtime ambient is lost.
export const DEFAULT_COOLDOWN_TARGET = 25;

// Read-only control chips shown in I5. Interactivity (callService) lands in I6.
const CONTROLS: Array<{ key: string; icon: string; labelKey: string }> = [
  { key: "power", icon: "mdi:power", labelKey: "control.power" },
  { key: "light", icon: "mdi:lightbulb", labelKey: "control.light" },
  { key: "fan", icon: "mdi:fan", labelKey: "control.fan" },
  { key: "steamer", icon: "mdi:pot-steam", labelKey: "control.steamer" },
];

// After a start, the integration optimistically flips power on, then the device
// reverts to off if it refuses (e.g. the door is open). We wait this long before
// concluding a start was blocked, so the optimistic on→off "blink" has settled.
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

  // ---- temperature graph (heatup / cooldown) ----
  // Separate from _tempSamples above: that buffer is coupled to _localEta's
  // reset semantics and capped at ~20 min. The graph needs its own, longer
  // buffers with phase-specific sampling and lifetimes.
  private _heatupSamples: TempSample[] = [];
  private _cooldownSamples: TempSample[] = [];
  // Context key (device|target) the heatup buffer belongs to; a change clears it.
  private _graphCtx?: string;
  // Last graph phase, so debug logging fires only on a phase change (not every update).
  private _prevGraphPhase?: "heatup" | "cooldown" | null;
  // Open cooldown window, if any (set on shutdown after a session).
  private _cooldownAnchor?: CooldownAnchor;
  // Temperature the current/last session started from (≈ room temp), captured at
  // the off/idle → heating transition and reused as the cooldown baseline.
  private _sessionStartTemp?: number;
  // When the current session powered on (epoch ms) — the start of the recorder
  // window used to backfill the heatup curve (Stage B).
  private _sessionStartAt?: number;
  // Phase keys whose history has already been fetched, so Stage B runs once per
  // window instead of on every update.
  private _historyFetched = new Set<string>();
  // Previous status, for edge detection in _trackGraph.
  private _prevStatus?: SaunaStatus;
  // Whether we've already tried to reconstruct a cooldown for the current
  // off-episode from the recorder (so we attempt it once, not every update).
  // Reset when the sauna is powered on again.
  private _cooldownReconstructAttempted = false;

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
      "show_heatup_graph",
      "show_cooldown_graph",
      "cooldown_include_heatup",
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
    this._config = config as unknown as SaunaCardConfig;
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
   * the heater physically refuses to start with the door open, so it gets the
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
      averages: this._averages.snapshot,
      lastSession: this._last.snapshot,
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
      : `${Math.round(fromCelsius(value, this._tempUnit()))}°`;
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
    const shown = Math.round(fromCelsius(value, unit));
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
  @state() private _preheatSubmitting = false;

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
      this._preheatSubmitting ||
      s.nextSessionIso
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

    this._preheatSubmitting = true;
    try {
      const scheduled = await scheduleReadyAt(
        this.hass,
        s,
        { ready_at: d.toISOString() },
        this._debug,
      );
      if (scheduled) this._preheatDraft = "";
    } finally {
      this._preheatSubmitting = false;
    }
  }

  private _onCancelPreheat(s: SaunaState): void {
    if (this.hass) cancelPreheat(this.hass, s, this._debug);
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
    this._clearStartTimer();
    this._runningLatch.dispose();
    this._costs.dispose();
    this._sessions.dispose();
    this._energy.dispose();
    this._time.dispose();
    this._averages.dispose();
    this._last.dispose();
    super.disconnectedCallback();
  }

  // Clear the optimistic target once the device reports the value we set, and
  // drop a stale "start failed" notice once the sauna is actually running.
  protected override updated(changed: PropertyValues): void {
    if (!changed.has("hass") || !this.hass) return;
    const s = this._state();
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
    if (changed.has("hass") || changed.has("_config")) {
      this._advanceLatchAndGraph();
    }
    // The cost readouts follow every update, whatever triggered it: a hass
    // change, a new config, a bare re-render (latch release), a reconnect or a
    // clock-driven refresh. One place instead of an event-by-event call.
    const s = this._runningLatch.apply(this._rawState());
    this._syncCosts(s);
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
      this._lang,
    );
  }

  /** Item keys a layout shows: its tile list, or the compact slots (which may
   * hold "name" or "none"; callers filter by catalog). */
  private _shownItemKeys(layout: SaunaLayout): string[] {
    const entries: unknown[] =
      layout === "compact"
        ? Object.values({
            ...DEFAULT_COMPACT_SLOTS,
            ...this._config.compact_slots,
          })
        : layout === "thermostat-hero"
          ? (this._config.hero_items ?? [])
          : (this._config.dashboard_tiles ?? DEFAULT_DASHBOARD_TILES);
    return entries.filter((e): e is string => typeof e === "string");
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
        lang: this._lang,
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
      lang: this._lang,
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

  // Drive the graph phase model and per-phase sample buffers. Kept independent of
  // _trackTemp/_tempSamples above (those serve _localEta and reset on a ~20-min
  // window); the graph needs longer, phase-specific buffers.
  private _trackGraph(s: SaunaState | null): void {
    const now = Date.now();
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
      this._sessionStartAt = now;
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
    const opened = cooldownAnchorOnStop(
      prev,
      status,
      this._sessionStartTemp,
      this._cooldownTargetC(),
      DEFAULT_COOLDOWN_TARGET,
      now,
    );
    if (opened) {
      this._cooldownAnchor = opened;
      this._cooldownSamples = [];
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
    if (this._cooldownAnchor && s) {
      const poweredOn =
        s.status === "heating" || s.status === "ready" || s.status === "idle";
      if (
        poweredOn ||
        isCooldownExpired(this._cooldownAnchor, s.currentTemp, now)
      ) {
        this._cooldownAnchor = undefined;
        this._cooldownSamples = [];
      }
    }

    // A new session (powered on) lets the next off-episode reconstruct afresh.
    if (status === "heating" || status === "ready" || status === "idle") {
      this._cooldownReconstructAttempted = false;
    }
    // No live anchor but possibly still cooling after a reload — rebuild it from
    // the recorder (the in-memory anchor doesn't survive a reload).
    if (s && !this._cooldownAnchor) this._maybeReconstructCooldown(s, now);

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
      const ctx = `${s.deviceId}|${s.targetTemp ?? ""}`;
      if (ctx !== this._graphCtx) {
        this._graphCtx = ctx;
        this._heatupSamples = [];
      }
      this._pushSample(this._heatupSamples, now, s.currentTemp, {
        onChange: true,
        minGapMs: 60000,
        windowMs: HEATUP_WINDOW_MS,
      });
    } else {
      // Left the heatup window — a later session starts a fresh curve.
      this._graphCtx = undefined;
    }

    if (phase === "cooldown" && s?.currentTemp !== undefined) {
      this._pushSample(this._cooldownSamples, now, s.currentTemp, {
        onChange: false,
        minGapMs: COOLDOWN_SAMPLE_INTERVAL_MS,
        windowMs: COOLDOWN_MAX_MS,
      });
    }

    // Only backfill from the recorder for a graph that will actually be shown —
    // a disabled curve (show_*_graph: false) must not trigger history fetches.
    const shownPhase = s ? this._graphPhaseFor(s) : null;
    if (s && shownPhase) this._maybeFetchHistory(s, shownPhase, now);

    this._prevStatus = status;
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
    if (this._cooldownAnchor || this._cooldownReconstructAttempted) return;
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
    const tempId = s.entities.currentTemperature;
    if (!switchId) return;
    this._cooldownReconstructAttempted = true;

    const since = new Date(now - COOLDOWN_MAX_MS);
    fetchLastSession(this.hass, switchId, since, new Date(now))
      .then((session) => {
        if (session === null) return;
        // Re-validate against the latest state — nothing flipped under us.
        const cur = this._state();
        if (
          !cur ||
          this._cooldownAnchor ||
          cur.status !== "off" ||
          cur.currentTemp === undefined ||
          cur.currentTemp <= target
        ) {
          return;
        }
        // Anchor at the shutoff (24h cap counts from there); with include-heatup
        // the curve extends back to the session's power-on.
        this._cooldownAnchor = {
          startedAt: session.offTime,
          baselineTemp: target,
        };
        this._cooldownSamples = [];
        dlog(this._debug, "reconstructed cooldown from recorder", {
          offTime: session.offTime,
          onTime: session.onTime,
          baselineTemp: target,
        });
        // Mark this window fetched so _maybeFetchHistory won't fetch it again.
        const key = this._phaseKey(cur, "cooldown");
        if (key) this._historyFetched.add(key);
        // Backfill the curve from the recorder, then render.
        const fetchFrom =
          this._config.cooldown_include_heatup !== false
            ? session.onTime
            : session.offTime;
        if (tempId && this.hass?.callWS) {
          fetchHistory(this.hass, tempId, new Date(fetchFrom), new Date(now))
            .then((remote) => {
              if (remote.length) {
                this._cooldownSamples = mergeHistory(
                  this._cooldownSamples,
                  remote,
                );
              }
              this.requestUpdate();
            })
            .catch(() => undefined);
        } else {
          this.requestUpdate();
        }
      })
      .catch(() => undefined);
  }

  /** A stable id for the open window, so history is fetched once per window. */
  private _phaseKey(
    s: SaunaState,
    phase: "heatup" | "cooldown",
  ): string | null {
    if (phase === "heatup") {
      // Include the session start so a later same-target session is a distinct
      // window and gets its own recorder backfill (the cache never shrinks).
      return `heatup|${s.deviceId}|${s.targetTemp ?? ""}|${this._sessionStartAt ?? ""}`;
    }
    if (this._cooldownAnchor) {
      return `cooldown|${s.deviceId}|${this._cooldownAnchor.startedAt}`;
    }
    return null;
  }

  /**
   * Stage B: once per window, backfill the curve from the HA recorder so it
   * covers the whole session and survives a reload. Fire-and-forget; merges the
   * fetched samples into the live buffer (additive, never clobbering live data)
   * and re-renders. Skipped without recorder access (e.g. in tests).
   */
  private _maybeFetchHistory(
    s: SaunaState,
    phase: "heatup" | "cooldown",
    now: number,
  ): void {
    if (!this.hass?.callWS) return;
    const entityId = s.entities.currentTemperature;
    if (!entityId) return;
    const key = this._phaseKey(s, phase);
    if (!key || this._historyFetched.has(key)) return;
    this._historyFetched.add(key);

    // Cooldown normally backfills from the shutoff; with include-heatup it
    // extends back to the session's power-on so the curve shows the full arc.
    const cooldownStart =
      this._config.cooldown_include_heatup !== false
        ? (this._sessionStartAt ?? this._cooldownAnchor?.startedAt ?? now)
        : (this._cooldownAnchor?.startedAt ?? now);
    const startMs =
      phase === "heatup"
        ? (this._sessionStartAt ?? now - HEATUP_WINDOW_MS)
        : cooldownStart;

    fetchHistory(this.hass, entityId, new Date(startMs), new Date(now))
      .then((remote) => {
        if (!remote.length) return;
        // The window may have changed while the fetch was in flight; only merge
        // if the same window is still open. Otherwise release the key, so the
        // next time this window is shown again (show_main or a graph flag
        // turned back on in the same session) fetches instead of leaving the
        // curve incomplete. An empty answer or an error keeps the key: those
        // must not retry on every hass update.
        const cur = this._state();
        const curPhase = cur ? this._graphPhaseFor(cur) : null;
        if (!cur || !curPhase || this._phaseKey(cur, curPhase) !== key) {
          this._historyFetched.delete(key);
          return;
        }
        if (curPhase === "heatup") {
          this._heatupSamples = mergeHistory(this._heatupSamples, remote);
        } else {
          this._cooldownSamples = mergeHistory(this._cooldownSamples, remote);
        }
        this.requestUpdate();
      })
      .catch(() => undefined);
  }

  // Append a sample to a buffer when due, and trim to a trailing time window.
  // `onChange` records on every temperature change (heatup, fast); otherwise the
  // sample is purely time-gated by `minGapMs` (cooldown, slow and sparse).
  private _pushSample(
    buf: TempSample[],
    now: number,
    temp: number,
    opts: { onChange: boolean; minGapMs: number; windowMs: number },
  ): void {
    const last = buf[buf.length - 1];
    const due =
      !last ||
      (opts.onChange && last.temp !== temp) ||
      now - last.t >= opts.minGapMs;
    if (due) buf.push({ t: now, temp });
    const cutoff = now - opts.windowMs;
    while (buf.length && buf[0].t < cutoff) buf.shift();
  }

  // Accumulate temperature samples while heating so _localEta can estimate a
  // countdown. Records on a temperature change (or at most once a minute) and
  // keeps a trailing ~20-minute window; clears on a fresh heat-up / target.
  private _trackTemp(s: SaunaState | null): void {
    if (!s || s.status !== "heating" || s.currentTemp === undefined) {
      this._tempSamples = [];
      this._trendCtx = undefined;
      return;
    }
    const ctx = `${s.deviceId}|${s.targetTemp ?? ""}`;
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
    const etaMin = s.status === "heating" ? this._eta(s) : undefined;
    const eta =
      etaMin !== undefined
        ? ` · ${this._t("common.minutes", { count: etaMin })}`
        : "";
    // Remote-off cue: the status pill keeps its text (the sauna is off, so "off")
    // but its icon becomes a lock — a visual signal that reads without hover.
    const icon = this._remoteBlocked(s) ? LOCK_ICON : STATUS_ICON[s.status];
    const inner = html`<ha-icon icon=${icon}></ha-icon> ${this._t(
        STATUS_KEY[s.status],
      )}${eta}`;
    return this._readout(
      MI_TAG.span,
      `badge status-${s.status}`,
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

  private _controlChips(s: SaunaState): TemplateResult {
    // A lock / compact_locked remote action greys every chip out.
    const locked = this._controlsLocked(s);
    // The power chip toggles the heater on/off — turning it on IS a start, so it
    // must respect the same block as the start button (e.g. an open door). The
    // auxiliary chips (light, fan, steamer) stay usable under disable_start.
    const startBlocked = this._remoteBlocked(s);
    return html`<div class="chips">
      ${CONTROLS.filter((c) => s.entities[c.key]).map((c) => {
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
    const scheduled = !!s.nextSessionIso;
    const fmt = (iso?: string): string => {
      if (!iso) return "";
      const d = new Date(iso);
      return Number.isNaN(d.getTime())
        ? ""
        : d.toLocaleString(undefined, {
            hour: "2-digit",
            minute: "2-digit",
          });
    };
    return html`<div class="preheat">
      <div class="preheat-head">
        <ha-icon icon="mdi:clock-start"></ha-icon>
        <span>${this._t("preheat.title")}</span>
      </div>
      ${scheduled
        ? html`<div class="preheat-info">
            <span
              >${this._t("label.preheat_ready_by")}:
              ${fmt(s.nextSessionIso)}</span
            >
            ${s.plannedStartIso
              ? html`<span
                  >${this._t("label.preheat_starts")}:
                  ${fmt(s.plannedStartIso)}</span
                >`
              : nothing}
            ${s.preheatCalibrated === false
              ? html`<span class="preheat-cal"
                  >${this._t("label.preheat_calibrating")}</span
                >`
              : nothing}
            <button
              type="button"
              class="btn"
              ?disabled=${locked}
              @click=${() => this._onCancelPreheat(s)}
            >
              ${this._t("action.cancel_preheat")}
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
              ?disabled=${locked || this._preheatSubmitting}
              aria-label=${this._t("label.preheat_ready_by")}
              @input=${this._onPreheatInput}
              @change=${this._onPreheatInput}
            />
            <button
              type="submit"
              class="btn"
              ?disabled=${locked ||
              this._preheatSubmitting ||
              !this._preheatDraft}
            >
              ${this._t("action.schedule_preheat")}
            </button>
          </form>`}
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
    const v = def.value(s, this._t);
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
              date: formatSessionDate(
                since,
                this._lang,
                this.hass?.config?.time_zone,
              ),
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
   * entry's name and icon. Hidden while the entity is missing/unavailable/
   * unknown; text states and a real 0 are shown. */
  private _customTile(entry: CustomTile): TemplateResult | typeof nothing {
    const st = visibleEntityState(this.hass, entry.entity);
    if (!st) return nothing;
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

  /** One configured entry: a catalog key or a custom sensor. */
  private _entryTile(
    s: SaunaState,
    entry: unknown,
  ): TemplateResult | typeof nothing {
    if (typeof entry === "string") {
      return isBadgeItemKey(entry) ? this._itemTile(s, entry) : nothing;
    }
    return isCustomTile(entry) ? this._customTile(entry) : nothing;
  }

  /** A tile grid for a configured, ordered list of entries (per layout). */
  private _tilesRow(
    s: SaunaState,
    entries: readonly unknown[],
  ): TemplateResult | typeof nothing {
    // Build the tiles first and drop the container entirely when every
    // configured entry is absent, so we never render an empty grid.
    const tiles = entries
      .map((e) => this._entryTile(s, e))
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
    const etaMin = heating ? this._eta(s) : undefined;
    const showEta = etaMin !== undefined;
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
          : showEta
            ? html`${this._t("state.ready")}:
              ${this._t("common.minutes", { count: etaMin! })}`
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
      phase === "heatup" ? this._heatupSamples : this._cooldownSamples;
    if (samples.length < 2) return nothing;
    const ref =
      phase === "heatup" ? s.targetTemp : this._cooldownAnchor?.baselineTemp;
    if (ref === undefined) return nothing;

    const W = 300;
    const H = 80;
    const PAD = { t: 10, r: 10, b: 8, l: 10 };
    const iW = W - PAD.l - PAD.r;
    const iH = H - PAD.t - PAD.b;

    const temps = samples.map((p) => p.temp);
    const lo = Math.min(ref, ...temps);
    const hi = Math.max(ref, ...temps);
    const padY = Math.max(2, (hi - lo) * 0.12);
    const yMin = lo - padY;
    const yMax = hi + padY;

    const tMin = samples[0].t;
    const tMax = samples[samples.length - 1].t;
    const dt = tMax - tMin || 1;
    const dy = yMax - yMin || 1;
    const x = (t: number): number => PAD.l + ((t - tMin) / dt) * iW;
    const y = (temp: number): number => PAD.t + (1 - (temp - yMin) / dy) * iH;

    const baseY = (H - PAD.b).toFixed(1);
    const ptsOf = (arr: TempSample[]): string =>
      arr.map((p) => `${x(p.t).toFixed(1)},${y(p.temp).toFixed(1)}`).join(" ");
    const areaOf = (arr: TempSample[]): string =>
      `${x(arr[0].t).toFixed(1)},${baseY} ${ptsOf(arr)} ` +
      `${x(arr[arr.length - 1].t).toFixed(1)},${baseY}`;
    const refY = y(ref).toFixed(1);
    const last = samples[samples.length - 1];
    const cur = s.currentTemp ?? last.temp;
    const cd = phase === "cooldown" ? "cooldown" : "";

    // Two-tone "session" arc: when the cooldown includes the heatup, split the
    // curve at its peak — the rising part in the heat colour, the falling part in
    // the cooldown colour.
    let peakIdx = 0;
    for (let i = 1; i < samples.length; i++) {
      if (samples[i].temp > samples[peakIdx].temp) peakIdx = i;
    }
    const twoTone =
      phase === "cooldown" &&
      this._config.cooldown_include_heatup !== false &&
      peakIdx > 0 &&
      peakIdx < samples.length - 1;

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

    let body: SVGTemplateResult;
    if (twoTone) {
      const rising = samples.slice(0, peakIdx + 1);
      const falling = samples.slice(peakIdx);
      body = svg`
        <polygon class="graph-area" points=${areaOf(rising)}></polygon>
        <polygon class="graph-area cooldown" points=${areaOf(falling)}></polygon>
        ${refLine}
        <polyline class="graph-line" points=${ptsOf(rising)} vector-effect="non-scaling-stroke"></polyline>
        <polyline class="graph-line cooldown" points=${ptsOf(falling)} vector-effect="non-scaling-stroke"></polyline>
        ${dot}`;
    } else {
      body = svg`
        <polygon class="graph-area ${cd}" points=${areaOf(samples)}></polygon>
        ${refLine}
        <polyline class="graph-line ${cd}" points=${ptsOf(samples)} vector-effect="non-scaling-stroke"></polyline>
        ${dot}`;
    }

    const aria =
      phase === "heatup"
        ? this._t("graph.aria_heatup", {
            cur: this._roundTemp(cur),
            tgt: this._roundTemp(ref),
          })
        : this._t("graph.aria_cooldown", {
            cur: this._roundTemp(cur),
            base: this._roundTemp(ref),
          });
    const captionKey = twoTone
      ? "graph.session"
      : phase === "heatup"
        ? "graph.heatup"
        : "graph.cooldown";

    // A clock-time axis under the curve: start, middle and end, so the span is
    // readable (especially a multi-hour cooldown). Wall-clock in the card locale.
    const fmtTime = (t: number): string =>
      new Date(t).toLocaleTimeString(this._lang, {
        hour: "2-digit",
        minute: "2-digit",
      });
    const axis =
      tMax > tMin
        ? html`<div class="graph-axis" aria-hidden="true">
            <span>${fmtTime(tMin)}</span>
            <span>${fmtTime((tMin + tMax) / 2)}</span>
            <span>${fmtTime(tMax)}</span>
          </div>`
        : nothing;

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

  // ---- layout: status-dashboard (default) ----

  private _renderDashboard(s: SaunaState): TemplateResult {
    const progress =
      s.currentTemp !== undefined && s.targetTemp && s.targetTemp > 0
        ? Math.max(0, Math.min(1, s.currentTemp / s.targetTemp))
        : 0;
    return html`<ha-card>
      <div class="head">
        <span class="title">${this._configName(s)}</span>
        ${this._showStatus ? this._statusBadge(s) : nothing}
      </div>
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
        )}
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
      <div class="head">
        <span class="title">${this._configName(s)}</span>
        ${this._showStatus ? this._statusBadge(s) : nothing}
      </div>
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
        ${this._tilesRow(s, this._config.hero_items ?? [])}
        ${this._showMain
          ? html`${this._presetChipsIf(s)} ${this._chips(s)}
            ${this._preheatIf(s)} ${this._ctaIf(s)}`
          : nothing}
      </div>
    </ha-card>`;
  }

  // ---- layout: compact ----

  /** Render one compact slot: an item, a custom sensor, the device name, or
   * nothing. */
  private _slot(
    s: SaunaState,
    value: TileEntry | undefined,
  ): TemplateResult | typeof nothing {
    if (!value) return nothing;
    if (typeof value === "object") return this._customSlot(value);
    if (value === "none") return nothing;
    if (value === "name") {
      return html`<span class="cname">${this._configName(s)}</span>`;
    }
    if (!isBadgeItemKey(value)) return nothing;
    const def = BADGE_ITEMS[value];
    const v = def.value(s, this._t);
    if (!v) return nothing;
    const cls = def.statusTinted ? `status-${s.status}` : "";
    // Remote-off cue in compact: the status slot's icon becomes a lock.
    const icon =
      value === "status" && this._remoteBlocked(s) ? LOCK_ICON : def.icon(s);
    const inner = html`<ha-icon icon=${icon}></ha-icon>
      <span class="cval"
        >${v.text}${v.unit
          ? html`<span class="cunit">${v.unit}</span>`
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
   * readable. */
  private _customSlot(entry: CustomTile): TemplateResult | typeof nothing {
    const st = visibleEntityState(this.hass, entry.entity);
    if (!st) return nothing;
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
    // The remote-off cue lives in the status slot; if the user removed status
    // from compact, surface the lock in the left slot so the cue isn't lost.
    const lockLeft =
      this._remoteBlocked(s) &&
      ![slots.left, slots.mid, slots.right].includes("status");
    const hideControls = this._controls === "none" || this._controlsHidden(s);
    return html`<ha-card>
      <div class="compact">
        <div class="cslot left">
          ${lockLeft
            ? html`<span class="citem"
                ><ha-icon icon=${LOCK_ICON}></ha-icon
              ></span>`
            : this._slot(s, slots.left)}
        </div>
        <div class="cslot mid">${this._slot(s, slots.mid)}</div>
        <div class="cslot right">${this._slot(s, slots.right)}</div>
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
      display: flex;
      justify-content: space-between;
      margin-top: 3px;
      font-size: 0.68rem;
      color: var(--secondary-text-color);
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
    .citem.status-heating .cval,
    .citem.status-ready .cval {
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
