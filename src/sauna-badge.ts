import {
  LitElement,
  html,
  css,
  nothing,
  type TemplateResult,
  type PropertyValues,
} from "lit";
import { property, state } from "lit/decorators.js";
import type {
  FormatLang,
  Hass,
  SaunaBadgeConfig,
  SaunaState,
  BadgeContent,
  BadgeVisual,
  BadgeLabelPosition,
  CostKey,
  EnergyStatKey,
  TimeStatKey,
  AverageKey,
  LastSessionField,
  CustomTile,
} from "./types";
import { pickIntegration } from "./adapter-registry";
import { isCooling, passEndedAt } from "./graph-phase";
import { CoolingLatch } from "./cooling-latch";
import { hassTempUnit, toCelsius } from "./utils/temperature";
import {
  STATUS_ICON,
  displayStatus,
  BADGE_ITEMS,
  isBadgeItemKey,
  type BadgeItemKey,
  type ItemValue,
  type TFn,
} from "./status";
import { detectLang, t } from "./i18n";
import { forecastReadyAt, SessionStartTracker } from "./utils/ready-time";
import { withPassLengths } from "./utils/duration";
import { fireMoreInfo } from "./utils/more-info";
import { CostsController, costKeyOfItem, withCosts } from "./utils/costs";
import {
  entityDisplayName,
  entityIcon,
  formatEntityState,
  iconTemplate,
  isCustomTile,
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
import { formatLang, formatSessionDate, timeDisplay } from "./utils/datetime";
import { numberDisplay } from "./utils/number-format";
import {
  RunningLatch,
  SESSION_STOPPED_EVENT,
  sessionKey,
  type SessionStoppedDetail,
} from "./running-latch";
import { logVersionBanner, dlog } from "./log";

const CONTENTS: BadgeContent[] = ["primary", "single", "row"];
const VISUALS: BadgeVisual[] = [
  "chip",
  "icon",
  "value",
  "ring_value",
  "ring_icon",
  "ring",
];
const LABEL_POSITIONS: BadgeLabelPosition[] = ["right", "below"];

/** Items shown by content="row" when the user hasn't picked any. */
export const DEFAULT_ITEMS: BadgeItemKey[] = [
  "status",
  "current_temp",
  "humidity",
];

/** HA badge base height in px; scaled by config.scale. */
const BASE_SIZE = 36;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** A single rendered value (icon + optional value + gauge progress). */
interface Unit {
  icon: string | TemplateResult;
  value: ItemValue | null;
  progress?: number;
  statusTinted: boolean;
  /** A short note for the value (an average's common window), shown or only
   * offered as a tooltip. */
  note?: { text: string; visible: boolean };
  /** Already translated label shown when the badge's labels are on. */
  label: string;
  /** Entity whose details a tap opens, for custom sensors. */
  tapEntity?: string;
}

function unitFromItem(
  key: BadgeItemKey,
  s: SaunaState,
  tr: TFn,
  note?: { text: string; visible: boolean },
): Unit {
  const def = BADGE_ITEMS[key];
  return {
    icon: def.icon(s),
    value: def.value(s, tr),
    progress: def.progress?.(s),
    statusTinted: !!def.statusTinted,
    label: tr(def.labelKey),
    note,
  };
}

/** The headline pairing: status icon + current temperature. */
function primaryUnit(s: SaunaState, tr: TFn): Unit {
  const u = unitFromItem("current_temp", s, tr);
  // Show the status icon (fire/check/…) rather than a plain thermometer, so the
  // default badge conveys status at a glance — its defining trait.
  u.icon = STATUS_ICON[displayStatus(s)];
  return u;
}

/**
 * A compact Lovelace badge for Harvia saunas. Reuses the card's adapter pipeline
 * and shared status/item catalog (src/status.ts), and offers the same
 * theme-first look in a small, configurable pill. Registered via
 * window.customBadges in index.ts.
 */
export class SaunaBadge extends LitElement {
  @property({ attribute: false }) hass?: Hass;

  @state() private _config: SaunaBadgeConfig = { type: "custom:sauna-badge" };

  // Hold-phase running latch: bridges the quiet PID gaps of an app-started
  // session so the badge doesn't blip to off mid-session (same flicker the card
  // fixes). Advanced once per hass update in willUpdate; applied in _state().
  // The requestUpdate callback re-renders at the grace expiry even if no hass
  // update lands.
  private _runningLatch = new RunningLatch(() => this.requestUpdate());

  // Session start for the shared ready-time estimate: looked up from history
  // only while an item that needs it is shown, once per session.
  private _sessionStart = new SessionStartTracker(() => this.requestUpdate());
  // Once a pass has shown Off it stays Off, as on the card.
  private _coolingLatch = new CoolingLatch();

  // Cost readouts: the chosen sensors plus, for periods without one, the
  // total's recorder statistics. Disposed on disconnect, made anew on reconnect
  // (HA reuses the element instance when the dashboard is edited).
  private _costs = this._newCostsController();

  private _newCostsController(): CostsController {
    return new CostsController(() => this.requestUpdate());
  }

  // Statistics-backed figures, one controller per catalog family so their slot
  // keys stay apart: session counts and energy per period. Same lifecycle as
  // the cost controller.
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

  // A re-attachment must restart the pass state even when hass and the config
  // are the same objects (no property change would otherwise trigger it).
  private _reconnected = false;

  static getStubConfig(): Record<string, unknown> {
    // Empty config → autodetect device + integration, default content/visual.
    return {};
  }

  static getConfigElement(): HTMLElement {
    return document.createElement("sauna-badge-editor");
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
        throw new Error(`sauna-badge: "${key}" must be a string`);
      }
    }
    if (
      config.content !== undefined &&
      !CONTENTS.includes(config.content as BadgeContent)
    ) {
      throw new Error(
        `sauna-badge: invalid content "${String(config.content)}"`,
      );
    }
    if (
      config.visual !== undefined &&
      !VISUALS.includes(config.visual as BadgeVisual)
    ) {
      throw new Error(`sauna-badge: invalid visual "${String(config.visual)}"`);
    }
    if (
      config.label_position !== undefined &&
      !LABEL_POSITIONS.includes(config.label_position as BadgeLabelPosition)
    ) {
      throw new Error(
        `sauna-badge: invalid label_position "${String(config.label_position)}"`,
      );
    }
    if (
      config.cooldown_target_temp !== undefined &&
      (typeof config.cooldown_target_temp !== "number" ||
        !Number.isFinite(config.cooldown_target_temp))
    ) {
      throw new Error('sauna-badge: "cooldown_target_temp" must be a number');
    }
    if (config.items !== undefined && !Array.isArray(config.items)) {
      throw new Error(`sauna-badge: "items" must be an array`);
    }
    if (config.single_item !== undefined && config.single_item !== null) {
      validateTileEntry(config.single_item, "single_item", "sauna-badge");
    }
    if (Array.isArray(config.items)) {
      config.items.forEach((entry, i) => {
        // A null row has always meant "empty" and is skipped.
        if (entry === null || entry === undefined) return;
        validateTileEntry(entry, `items[${i}]`, "sauna-badge");
      });
    }
    if (config.entity_map !== undefined && !isPlainObject(config.entity_map)) {
      throw new Error(`sauna-badge: "entity_map" must be an object`);
    }
    for (const key of [
      "show_label",
      "show_version",
      "debug",
      "include_heat_up",
    ]) {
      if (config[key] !== undefined && typeof config[key] !== "boolean") {
        throw new Error(`sauna-badge: "${key}" must be a boolean`);
      }
    }
    if (
      config.scale !== undefined &&
      (typeof config.scale !== "number" ||
        !Number.isFinite(config.scale) ||
        config.scale <= 0)
    ) {
      throw new Error(`sauna-badge: "scale" must be a positive number`);
    }
    for (const key of [
      "cost_entities",
      "session_entities",
      "energy_entities",
      "time_entities",
    ]) {
      const map = config[key];
      if (map !== undefined && !isPlainObject(map)) {
        throw new Error(`sauna-badge: "${key}" must be an object`);
      }
      if (isPlainObject(map)) {
        for (const [k, v] of Object.entries(map)) {
          if (typeof v !== "string") {
            throw new Error(`sauna-badge: "${key}.${k}" must be a string`);
          }
        }
      }
    }
    if (
      config.show_cost_currency !== undefined &&
      typeof config.show_cost_currency !== "boolean"
    ) {
      throw new Error(`sauna-badge: "show_cost_currency" must be a boolean`);
    }
    if (
      config.cost_currency !== undefined &&
      typeof config.cost_currency !== "string"
    ) {
      throw new Error(`sauna-badge: "cost_currency" must be a string`);
    }
    const decimals = config.cost_decimals;
    if (
      decimals !== undefined &&
      (typeof decimals !== "number" ||
        !Number.isInteger(decimals) ||
        decimals < 0 ||
        decimals > 10)
    ) {
      throw new Error(`sauna-badge: "cost_decimals" must be an integer 0–10`);
    }
    this._config = config as unknown as SaunaBadgeConfig;
    // Log the version banner once per instance, unless explicitly opted out.
    // Absent flag ⇒ on, so existing configs keep logging.
    if (!this._versionLogged && this._config.show_version !== false) {
      logVersionBanner("Sauna Badge");
      this._versionLogged = true;
    }
  }

  private get _lang(): string {
    return detectLang(this.hass, this._config.language);
  }

  /** What times, dates and numbers are written with. */
  private get _formatLang(): FormatLang {
    return formatLang(this._config.locale, this._lang);
  }

  private get _content(): BadgeContent {
    return this._config.content ?? "primary";
  }

  private get _visual(): BadgeVisual {
    return this._config.visual ?? "chip";
  }

  private get _scale(): number {
    return this._config.scale && this._config.scale > 0
      ? this._config.scale
      : 1;
  }

  private get _showLabel(): boolean {
    return this._config.show_label === true;
  }

  private get _labelPos(): BadgeLabelPosition {
    return this._config.label_position ?? "right";
  }

  private get _debug(): boolean {
    return this._config.debug === true;
  }

  private _t = (key: string, vars?: Record<string, string | number>): string =>
    t(key, this._lang, vars);

  // Release the badge's own latch when a card stops this device's session: the
  // badge has no stop control and, for an app-started session, may see no hass
  // change to notice the stop, so without this it would show on until the grace.
  private _onSessionStopped = (e: Event): void => {
    const key = (e as CustomEvent<SessionStoppedDetail>).detail?.key;
    const cur = this._rawState();
    if (!cur || sessionKey(cur) !== key) return;
    this._runningLatch.notifyStopped();
    // The re-render syncs the cost readouts from the released state.
    this.requestUpdate();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    // Revive the cost controller after a disconnect and request an update, so
    // the readouts are synced again even without a new hass or config.
    if (this._costs.disposed) this._costs = this._newCostsController();
    this._reconnected = true;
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
    // A re-attached badge looks the session up afresh.
    this._resetDeviceState();
    this._costs.dispose();
    this._sessions.dispose();
    this._energy.dispose();
    this._time.dispose();
    this._averages.dispose();
    this._last.dispose();
    super.disconnectedCallback();
  }

  /** The one place that drops what belongs to the shown device and pass. The
   * running latch keys its own context, and the cost controller is disposed
   * with the connection and re-synced every update, so neither is dropped
   * here. */
  private _resetDeviceState(): void {
    this._sessionStart.reset();
    this._coolingLatch.reset();
  }

  /** The one place that restarts it: advance the latch from the raw state and
   * feed the session-start tracker again. */
  private _restartDeviceState(): void {
    this._runningLatch.advance(this._rawState());
    this._trackSessionStart();
  }

  // Advance the hold-phase latch once per update, from the raw state, before
  // render consumes the latched _state(). Also on a config change: re-pointing
  // device_id / integration / entity_map selects a different raw state, and the
  // old device's armed latch must not be applied to it (the latch's context key
  // resets itself once advance() sees the new state).
  protected override willUpdate(changed: PropertyValues): void {
    if (!this.hass) return;
    if (changed.has("hass") || changed.has("_config") || this._reconnected) {
      this._reconnected = false;
      this._restartDeviceState();
    }
    // Sync on every update, whatever triggered it (hass, config, a latch
    // release, a reconnect): one place instead of an event-by-event call.
    this._syncFigures();
  }

  /** Feed the session-start tracker, and look the start up when an item that
   * shows time-to-ready needs it. */
  private _trackSessionStart(): void {
    const s = this._state();
    if (!s) return;
    const now = Date.now();
    // The configured role first: a temporarily missing entity is not a new
    // device or pass.
    const e = this._config.entity_map ?? {};
    this._sessionStart.track(
      s.deviceId,
      e.heating ??
        e.power ??
        e.thermostat ??
        s.entities.heating ??
        s.entities.power ??
        s.entities.thermostat,
      s.powerOn,
      now,
      s.powerChangedAt,
    );
    this._coolingLatch.observe(s, this._rawCooling(s, now), this._passEnd(s));
    // Only an item that shows time-to-ready needs the start, and only while
    // the sauna heats: one history call per session, never per update.
    if (s.status === "heating" && this._needsEstimate(s)) {
      this._sessionStart.maybeFetch(this.hass, now);
    }
  }

  /** Item keys this badge renders (mirrors _units). A row's empty choice is
   * ignored here: the badge always shows the item it names. */
  private _shownKeys(): BadgeItemKey[] {
    if (this._content === "single") {
      const item = tileItemKey(this._config.single_item);
      return [isBadgeItemKey(item) ? item : "current_temp"];
    }
    if (this._content === "row") {
      const configured = (this._config.items ?? [])
        .map((e) => tileItemKey(e))
        .filter(isBadgeItemKey);
      return configured.length ? configured : DEFAULT_ITEMS;
    }
    return ["current_temp"];
  }

  /** Whether a shown item displays time-to-ready (a real countdown wins over
   * the remaining item's estimate fallback). */
  private _needsEstimate(s: SaunaState): boolean {
    const keys = this._shownKeys();
    if (keys.includes("eta") || keys.includes("ready_at")) return true;
    return (
      keys.includes("remaining") &&
      !(s.remainingMinutes !== undefined && s.remainingMinutes > 0)
    );
  }

  /** Estimated ready time, with the shared rule when the start is known.
   * Without a start the card's fallback applies: the raw integration ETA (the
   * badge has no local trend to derive one). */
  private _etaAt(s: SaunaState, now: number): number | undefined {
    const start = this._sessionStart.start;
    const clock = s.readyAtIso === undefined ? NaN : Date.parse(s.readyAtIso);
    return forecastReadyAt({
      now,
      start,
      heatUpMin: s.heatUpMinutes,
      etaMin: s.readyEtaMinutes,
      readyAtMs: Number.isFinite(clock) ? clock : undefined,
      learnedMin: s.status === "heating" ? s.estimatedHeatUpMinutes : undefined,
    });
  }

  /** The state items render from: while heating, the shared estimate replaces
   * the raw one (the card does the same). */
  private _displayState(s: SaunaState): SaunaState {
    // The pass lengths carry the heat-up rule once, for every surface.
    const base = withPassLengths(s, this._config.include_heat_up !== false);
    if (s.status !== "heating") return base;
    const now = Date.now();
    const at = this._etaAt(base, now);
    return {
      ...base,
      readyEtaMinutes:
        at === undefined
          ? undefined
          : Math.max(1, Math.round((at - now) / 60000)),
      readyAtIso: at === undefined ? undefined : new Date(at).toISOString(),
    };
  }

  /** Refresh the cost and session readouts from the current config. */
  private _syncFigures(): void {
    const s = this._runningLatch.apply(this._rawState());
    this._costs.sync(
      this.hass,
      {
        entities: this._config.cost_entities,
        currency: this._config.cost_currency,
        showCurrency: this._config.show_cost_currency,
        decimals: this._config.cost_decimals,
      },
      this._visibleCostKeys(),
      this._formatLang,
    );
    this._sessions.sync(
      this.hass,
      sessionFigures(
        this.hass,
        s,
        this._visibleSessionStats(),
        this._config.session_entities,
      ),
    );
    this._energy.sync(
      this.hass,
      energyFigures(
        this.hass,
        s,
        this._visibleEnergyStats(),
        this._config.energy_entities,
      ),
    );
    this._time.sync(
      this.hass,
      timeFigures(
        this.hass,
        s,
        this._visibleTimeStats(),
        this._config.time_entities,
      ),
    );
    this._averages.sync(
      this.hass,
      {
        count: this._config.session_entities?.total ?? s?.entities.records,
        length:
          this._config.time_entities?.total ?? s?.entities.totalBathingHours,
        energy: this._config.energy_entities?.total ?? s?.entities.energy,
        cost: this._config.cost_entities?.total,
      },
      this._visibleAverageKeys(),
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
    this._last.sync(this.hass, s, this._visibleLastSessionFields(), {
      lang: this._formatLang,
      cost: {
        entities: this._config.cost_entities,
        currency: this._config.cost_currency,
        showCurrency: this._config.show_cost_currency,
        decimals: this._config.cost_decimals,
      },
    });
  }

  /** Item keys the badge shows: the single item, or the row's items (the
   * primary content shows none of the catalog items). A row's empty choice is
   * ignored: the badge always shows the item it names. */
  private _shownItemKeys(): string[] {
    const entries: unknown[] =
      this._content === "single"
        ? [this._config.single_item]
        : this._content === "row"
          ? (this._config.items ?? [])
          : [];
    return entries
      .map((e) => tileItemKey(e))
      .filter((k): k is string => k !== undefined);
  }

  /** Cost figures the badge shows: the single item, or the row's items. */
  private _visibleCostKeys(): Set<CostKey> {
    const keys = new Set<CostKey>();
    for (const item of this._shownItemKeys()) {
      const key = costKeyOfItem(item);
      if (key) keys.add(key);
    }
    return keys;
  }

  /** Statistics-backed session figures the badge shows: the single item, or
   * the row's items (the primary content shows no session count). */
  private _visibleSessionStats(): Set<SessionFigureKey> {
    const figures = new Set<SessionFigureKey>();
    for (const item of this._shownItemKeys()) {
      const figure = sessionFigureOfItem(item);
      if (figure) figures.add(figure);
    }
    return figures;
  }

  /** Statistics-backed energy figures the badge shows, like the sessions. */
  private _visibleEnergyStats(): Set<EnergyStatKey> {
    const figures = new Set<EnergyStatKey>();
    for (const item of this._shownItemKeys()) {
      const figure = energyStatKeyOfItem(item);
      if (figure) figures.add(figure);
    }
    return figures;
  }

  /** Sauna time figures the badge shows. */
  private _visibleTimeStats(): Set<TimeStatKey> {
    const figures = new Set<TimeStatKey>();
    for (const item of this._shownItemKeys()) {
      const figure = timeStatKeyOfItem(item);
      if (figure) figures.add(figure);
    }
    return figures;
  }

  /** Average figures the badge shows. */
  private _visibleAverageKeys(): Set<AverageKey> {
    const keys = new Set<AverageKey>();
    for (const item of this._shownItemKeys()) {
      const key = averageKeyOfItem(item);
      if (key) keys.add(key);
    }
    return keys;
  }

  /** Last-session fields the badge shows. */
  private _visibleLastSessionFields(): Set<LastSessionField> {
    const fields = new Set<LastSessionField>();
    for (const item of this._shownItemKeys()) {
      const field = lastSessionFieldOfItem(item);
      if (field) fields.add(field);
    }
    return fields;
  }

  // Raw derived state, straight from the adapter (no hold-phase latch).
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

  /** When the current pass ended (see passEndedAt). */
  private _passEnd(s: SaunaState): number | undefined {
    return passEndedAt(s.powerChangedAt, this._sessionStart.seenOffAt);
  }

  /** The cooling rule before the latch; the badge has no cooldown window. */
  private _rawCooling(s: SaunaState, now: number): boolean {
    return isCooling(
      s.status,
      s.currentTemp,
      this._cooldownTargetC(),
      undefined,
      this._passEnd(s),
      now,
    );
  }

  /** cooldown_target_temp is in Home Assistant's unit; the limit is °C. */
  private _cooldownTargetC(): number | undefined {
    const v = this._config.cooldown_target_temp;
    return v === undefined ? undefined : toCelsius(v, hassTempUnit(this.hass));
  }

  // The state render reads: raw state corrected by the hold-phase latch, with
  // the cost, session and energy readouts folded in for their items.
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
      timeDisplay: timeDisplay(this.hass, this._formatLang),
      numberDisplay: numberDisplay(this.hass, this._formatLang),
    };
  }

  /** One unit for a configured entry (catalog item or custom sensor). */
  private _entryUnit(entry: unknown, s: SaunaState): Unit | undefined {
    const item = tileItemKey(entry);
    if (item !== undefined) {
      return isBadgeItemKey(item)
        ? unitFromItem(item, s, this._t, this._note(item, s))
        : undefined;
    }
    return isCustomTile(entry) ? this._customUnit(entry) : undefined;
  }

  /** A custom sensor as a badge unit: HA's formatted value, its own name and
   * icon, hidden while the entity is not readable. */
  private _customUnit(entry: CustomTile): Unit {
    const st = visibleEntityState(this.hass, entry.entity);
    return {
      icon: entityIcon(this.hass, entry, st),
      value: st ? { text: formatEntityState(this.hass, st) } : null,
      statusTinted: false,
      label: entityDisplayName(this.hass, entry),
      tapEntity: entry.entity,
    };
  }

  private _units(s: SaunaState): Unit[] {
    const ds = this._displayState(s);
    if (this._content === "single") {
      const configured = this._entryUnit(this._config.single_item, ds);
      const item = tileItemKey(this._config.single_item);
      const key: BadgeItemKey = isBadgeItemKey(item) ? item : "current_temp";
      return [configured ?? unitFromItem(key, ds, this._t, this._note(key, s))];
    }
    if (this._content === "row") {
      const raw = this._config.items ?? [];
      const valid = raw.some((e) => {
        const item = tileItemKey(e);
        return item !== undefined ? isBadgeItemKey(item) : isCustomTile(e);
      });
      const entries: unknown[] = valid ? raw : DEFAULT_ITEMS;
      const units = entries
        .map((e) => this._entryUnit(e, ds))
        .filter((u): u is Unit => u !== undefined && u.value !== null);
      // If nothing in the selection has a value, fall back to status so the
      // badge never renders as an empty pill.
      return units.length ? units : [unitFromItem("status", ds, this._t)];
    }
    return [primaryUnit(ds, this._t)];
  }

  // ---- rendering ----

  private _ring(
    u: Unit,
    s: SaunaState,
    center: TemplateResult | typeof nothing,
  ): TemplateResult {
    const p = u.progress ?? 0;
    // 270° gauge, mirroring the card's thermostat-hero dial.
    const CIRC = 2 * Math.PI * 44;
    const ARC = CIRC * 0.75;
    const col =
      s.status === "ready"
        ? "var(--success-color, #43a047)"
        : "var(--sauna-heat-color)";
    return html`<span class="ring">
      <svg viewBox="0 0 120 120">
        <circle
          class="track"
          cx="60"
          cy="60"
          r="44"
          stroke-dasharray="${ARC.toFixed(1)} ${CIRC.toFixed(1)}"
          transform="rotate(135 60 60)"
        ></circle>
        <circle
          class="arc"
          cx="60"
          cy="60"
          r="44"
          stroke=${col}
          stroke-dasharray="${(ARC * p).toFixed(1)} ${CIRC.toFixed(1)}"
          transform="rotate(135 60 60)"
        ></circle>
      </svg>
      <span class="center">${center}</span>
    </span>`;
  }

  private _icon(u: Unit, cls: string): TemplateResult {
    return html`<span class="ic ${cls}">${iconTemplate(u.icon)}</span>`;
  }

  private _value(u: Unit, cls: string): TemplateResult {
    const v = u.value;
    const custom = u.tapEntity ? "custom" : "";
    if (!v) return html`<span class="val ${custom}">—</span>`;
    return html`<span class="val ${cls} ${custom}"
      >${v.text}${v.unit
        ? html`<span class="unit">${v.unit}</span>`
        : nothing}</span
    >`;
  }

  private _renderUnit(u: Unit, s: SaunaState): TemplateResult {
    const cls = u.statusTinted ? `status-${displayStatus(s)}` : "";
    let core: TemplateResult;
    switch (this._visual) {
      case "icon":
        core = this._icon(u, cls);
        break;
      case "value":
        core = this._value(u, cls);
        break;
      case "ring":
        core = this._ring(u, s, nothing);
        break;
      case "ring_icon":
        core = this._ring(u, s, this._icon(u, cls));
        break;
      case "ring_value":
        // Keep the unit in the gauge centre (e.g. "35%"), don't drop it.
        core = this._ring(
          u,
          s,
          u.value ? html`${u.value.text}${u.value.unit ?? ""}` : html`—`,
        );
        break;
      case "chip":
      default:
        core = html`${this._icon(u, cls)}${this._value(u, cls)}`;
    }
    const note = u.note?.visible
      ? html`<span class="note">${u.note.text}</span>`
      : u.note
        ? html`<span class="sr">${u.note.text}</span>`
        : nothing;
    const label = this._showLabel
      ? html`<span class="lbl ${u.tapEntity ? "custom" : ""}">${u.label}</span>`
      : nothing;
    // Keep icon+value together on one line; only the label moves below it.
    return html`<span
      class="seg"
      title=${u.note && !u.note.visible ? u.note.text : nothing}
      ><span class="core">${core}${note}</span>${label}</span
    >`;
  }

  private _doorWarn(): TemplateResult {
    // Name what is open (matches the card's "Door: Open"), not just "Open".
    return html`<span class="seg"
      ><span class="ic"><ha-icon icon="mdi:alert"></ha-icon></span
      ><span class="val"
        >${this._t("label.door")}: ${this._t("door.open")}</span
      ></span
    >`;
  }

  private _title(s: SaunaState, units: Unit[] = []): string {
    if (this._config.name) return this._config.name;
    // A badge that is only custom sensors is named after the first one, since
    // that is what a tap opens.
    const onlyCustom =
      units.length > 0 && units.every((u) => u.tapEntity !== undefined);
    if (onlyCustom) return units[0].label;
    const dev = this.hass?.devices?.[s.deviceId];
    return dev?.name_by_user ?? dev?.name ?? this._t("card.name");
  }

  /** The note for an average: since when its window runs. Visibly only for a
   * chosen period; for the whole history it is a tooltip. */
  private _note(
    key: BadgeItemKey,
    s: SaunaState,
  ): { text: string; visible: boolean } | undefined {
    const average = averageKeyOfItem(key);
    const since = average ? s.averages?.since?.[average] : undefined;
    if (since === undefined) return undefined;
    return {
      text: this._t("label.average_window", {
        date: formatSessionDate(
          since,
          timeDisplay(this.hass, this._formatLang),
        ),
      }),
      visible:
        this._config.average_period !== undefined &&
        this._config.average_period !== "total",
    };
  }

  private _tap(s: SaunaState, units: Unit[] = []): void {
    // A badge made of custom sensors only opens the first one. As soon as a
    // sauna value is in the row, the pill keeps opening the sauna itself.
    const onlyCustom =
      units.length > 0 && units.every((u) => u.tapEntity !== undefined);
    if (onlyCustom) {
      fireMoreInfo(this, units[0].tapEntity!);
      return;
    }
    const id =
      s.entities.thermostat ?? s.entities.power ?? Object.values(s.entities)[0];
    if (!id) return;
    fireMoreInfo(this, id);
  }

  private _renderHost(
    inner: TemplateResult,
    s: SaunaState,
    warn = false,
    units: Unit[] = [],
  ): TemplateResult {
    const size = BASE_SIZE * this._scale;
    const cls = [
      "b",
      this._content === "row" ? "multi" : "",
      this._showLabel && this._labelPos === "below" ? "below" : "",
      warn ? "warn" : "",
    ]
      .filter(Boolean)
      .join(" ");
    return html`<div
      class=${cls}
      style="--s:${size}px"
      role="button"
      tabindex="0"
      aria-haspopup="dialog"
      aria-label=${this._title(s, units)}
      title=${this._title(s, units)}
      @click=${() => this._tap(s, units)}
      @keydown=${(e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          this._tap(s, units);
        }
      }}
    >
      ${inner}
    </div>`;
  }

  override render(): TemplateResult | typeof nothing {
    if (!this.hass) return nothing;
    const s = this._state();
    if (!s) return nothing;
    // Safety: door open while heating is surfaced over everything else.
    if (s.doorOpen && s.heatingActive) {
      return this._renderHost(this._doorWarn(), s, true);
    }
    const units = this._units(s);
    if (units.length === 0) return nothing;
    return this._renderHost(
      html`${units.map((u) => this._renderUnit(u, s))}`,
      s,
      false,
      units,
    );
  }

  static override styles = css`
    :host {
      --sauna-heat-color: #ff7a18;
      display: inline-flex;
    }
    .b {
      --s: 36px;
      display: inline-flex;
      align-items: center;
      gap: calc(var(--s) * 0.18);
      height: var(--s);
      padding: 0 calc(var(--s) * 0.3);
      border-radius: 999px;
      background: var(--ha-card-background, var(--card-background-color, #fff));
      border: 1px solid var(--divider-color);
      color: var(--primary-text-color);
      font-size: calc(var(--s) * 0.4);
      font-weight: 600;
      line-height: 1;
      white-space: nowrap;
      box-sizing: border-box;
      cursor: pointer;
    }
    .b:focus-visible {
      outline: 2px solid var(--primary-color);
      outline-offset: 2px;
    }
    /* Label below: the pill stays a single horizontal row of segments; only
       each segment stacks its label under the icon+value (never wraps). */
    .b.below {
      height: auto;
      padding: calc(var(--s) * 0.18) calc(var(--s) * 0.3);
      border-radius: calc(var(--s) * 0.5);
    }
    .b.multi {
      gap: calc(var(--s) * 0.3);
    }
    .seg {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--s) * 0.16);
    }
    .core {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--s) * 0.16);
    }
    .b.below .seg {
      flex-direction: column;
      gap: 2px;
    }
    .b.multi .seg + .seg {
      border-left: 1px solid var(--divider-color);
      padding-left: calc(var(--s) * 0.3);
    }
    .ic {
      display: inline-flex;
      width: calc(var(--s) * 0.62);
      height: calc(var(--s) * 0.62);
    }
    .ic ha-icon {
      --mdc-icon-size: calc(var(--s) * 0.62);
      width: calc(var(--s) * 0.62);
      height: calc(var(--s) * 0.62);
    }
    .val {
      font-variant-numeric: tabular-nums;
    }
    /* A custom sensor's name and value can be any length: clip them instead of
       stretching the pill. */
    .val.custom {
      max-width: 22ch;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .lbl.custom {
      max-width: 14ch;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .unit {
      font-size: 0.66em;
      color: var(--secondary-text-color);
      margin-left: 1px;
    }
    .lbl {
      font-size: 0.72em;
      font-weight: 550;
      color: var(--secondary-text-color);
    }
    .note {
      font-size: 0.6em;
      color: var(--secondary-text-color);
      white-space: nowrap;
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
    .b.below .lbl {
      font-size: 0.6em;
    }
    /* status tint (shared vocabulary with the card) */
    .status-heating {
      color: var(--sauna-heat-color);
    }
    .status-ready {
      color: var(--success-color, #43a047);
    }
    .status-cooling {
      color: var(--info-color, #039be5);
    }
    /* ring gauge */
    .ring {
      position: relative;
      display: inline-flex;
      width: calc(var(--s) * 0.86);
      height: calc(var(--s) * 0.86);
    }
    .ring svg {
      width: 100%;
      height: 100%;
    }
    .ring circle {
      fill: none;
      stroke-width: 12;
      stroke-linecap: round;
    }
    .ring .track {
      stroke: var(--divider-color);
    }
    .ring .center {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: calc(var(--s) * 0.3);
      font-weight: 700;
    }
    .ring .center .ic {
      width: calc(var(--s) * 0.46);
      height: calc(var(--s) * 0.46);
    }
    .ring .center .ic ha-icon {
      --mdc-icon-size: calc(var(--s) * 0.46);
      width: calc(var(--s) * 0.46);
      height: calc(var(--s) * 0.46);
    }
    /* door-open-while-heating warning */
    .b.warn {
      background: var(--error-color, #db4437);
      border-color: transparent;
      color: var(--text-primary-color, #fff);
    }
    .b.warn .unit {
      color: inherit;
    }
  `;
}

if (!customElements.get("sauna-badge")) {
  customElements.define("sauna-badge", SaunaBadge);
}

declare global {
  interface HTMLElementTagNameMap {
    "sauna-badge": SaunaBadge;
  }
}
