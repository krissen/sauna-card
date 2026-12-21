import { LitElement, html, css, nothing, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import type {
  CostEntities,
  Hass,
  PeriodicEntities,
  SaunaCardConfig,
  SaunaLayout,
  TileEntry,
} from "./types";
import { detectLang, t, SUPPORTED_LOCALES } from "./i18n";
import {
  isBadgeItemKey,
  itemHasAlternative,
  type BadgeItemKey,
} from "./status";
import {
  DEFAULT_DASHBOARD_TILES,
  DEFAULT_COMPACT_SLOTS,
  CONTROLS,
} from "./sauna-card";
import {
  DEFAULT_MONTH_TABLE_COLUMNS,
  DEFAULT_MONTH_TABLE_MONTHS,
  DEFAULT_MONTH_TABLE_WEEKS,
  MONTH_COLUMNS,
} from "./utils/month-table";
import { MANUAL_ENTITY_CATALOG } from "./adapters/manual";
import { renderAdvancedToggles } from "./editor/advanced-toggles";
import {
  ENERGY_MAP_ROWS,
  SESSION_MAP_ROWS,
  TIME_MAP_ROWS,
  entityMapStyles,
  renderCostEntities,
  renderEntityMapSection,
} from "./editor/cost-entities";
import {
  panelLoader,
  panelStyles,
  pickFields,
  renderPanel,
} from "./editor/panel";
import { renderTileList, tileListStyles } from "./editor/tile-list";
import {
  fallbackFor,
  isCatalogTile,
  isCustomTile,
  tileItemKey,
} from "./utils/tile-entries";
import { hassTempUnit } from "./utils/temperature";
import { AVERAGE_PERIOD_CHOICES, averageKeyOfItem } from "./utils/averages";

interface SchemaItem {
  name: string;
  selector: Record<string, unknown>;
}

// Field name → i18n label key.
const LABEL_KEY: Record<string, string> = {
  name: "editor.name",
  integration: "editor.integration",
  device_id: "editor.device",
  layout: "editor.layout",
  show_tile_icons: "editor.show_tile_icons",
  show_main: "editor.show_main",
  show_status: "editor.show_status",
  controls: "editor.controls",
  buttons: "editor.buttons",
  show_presets: "editor.show_presets",
  show_preheat: "editor.show_preheat",
  remote_off_action: "editor.remote_off_action",
  show_heatup_graph: "editor.show_heatup_graph",
  show_heatup_forecast: "editor.show_heatup_forecast",
  show_cooldown_graph: "editor.show_cooldown_graph",
  cooldown_target_temp: "editor.cooldown_target_temp",
  cooldown_include_heatup: "editor.cooldown_include_heatup",
  include_heat_up: "editor.include_heat_up",
  tap_more_info: "editor.tap_more_info",
  show_start_cost: "editor.show_start_cost",
  cost_currency: "editor.cost_currency",
  show_cost_currency: "editor.show_cost_currency",
  cost_decimals: "editor.cost_decimals",
  table: "editor.table",
  table_period: "editor.table_period",
  table_length: "editor.table_length",
  table_columns: "editor.table_columns",
  average_period: "editor.average_period",
  language: "editor.language",
};

// Boolean options that default to on. The editor shows them on (render()'s data
// normalisation), and a default-equal value is stripped on emit so it isn't
// baked into the config (see _valueChanged).
const DEFAULT_ON_BOOLEANS = [
  "show_main",
  "show_status",
  "show_presets",
  "show_heatup_graph",
  "show_heatup_forecast",
  "show_cooldown_graph",
  "cooldown_include_heatup",
  "include_heat_up",
  "tap_more_info",
  "show_start_cost",
  "show_cost_currency",
] as const;

/** A layout's configurable tile list: which config key, its defaults, its title. */
interface TileSpec {
  configKey: "dashboard_tiles" | "hero_items";
  defaults: readonly BadgeItemKey[];
  titleKey: string;
}

// Only layouts with a configurable tile area appear here (compact uses slots,
// added in a later increment).
const LAYOUT_TILES: Partial<Record<SaunaLayout, TileSpec>> = {
  "status-dashboard": {
    configKey: "dashboard_tiles",
    defaults: DEFAULT_DASHBOARD_TILES,
    titleKey: "editor.tiles_dashboard",
  },
  "thermostat-hero": {
    configKey: "hero_items",
    defaults: [],
    titleKey: "editor.tiles_hero",
  },
};

// The foldable panels, in display order, with the form fields each holds (also
// in display order). Every schema field sits above the panels (TOP_FIELDS,
// LAYOUT_FIELDS) or in exactly one panel; a panel with no field to show and no
// section of its own is left out.
type PanelId =
  | "content"
  | "controls"
  | "graphs"
  | "statistics"
  | "costs"
  | "own_sensors"
  | "advanced";

const TOP_FIELDS = ["name", "integration", "device_id"];
const LAYOUT_FIELDS = ["layout"];

const PANELS: ReadonlyArray<{
  id: PanelId;
  titleKey: string;
  icon: string;
  fields: readonly string[];
}> = [
  {
    id: "content",
    titleKey: "editor.content",
    icon: "mdi:view-dashboard-outline",
    fields: ["show_tile_icons", "show_status", "show_main"],
  },
  {
    id: "controls",
    titleKey: "editor.panel_controls",
    icon: "mdi:gesture-tap-button",
    fields: [
      "controls",
      "buttons",
      "show_presets",
      "show_preheat",
      "remote_off_action",
    ],
  },
  {
    id: "graphs",
    titleKey: "editor.panel_graphs",
    icon: "mdi:chart-bell-curve-cumulative",
    fields: [
      "show_heatup_graph",
      "show_heatup_forecast",
      "show_cooldown_graph",
      "cooldown_target_temp",
      "cooldown_include_heatup",
    ],
  },
  {
    id: "statistics",
    titleKey: "editor.panel_statistics",
    icon: "mdi:table",
    fields: [
      "table",
      "table_period",
      "table_length",
      "table_columns",
      "average_period",
      "include_heat_up",
    ],
  },
  {
    id: "costs",
    titleKey: "editor.panel_costs",
    icon: "mdi:cash-multiple",
    fields: [
      "cost_currency",
      "show_cost_currency",
      "cost_decimals",
      "show_start_cost",
    ],
  },
  {
    id: "own_sensors",
    titleKey: "editor.panel_own_sensors",
    icon: "mdi:import",
    fields: [],
  },
  {
    id: "advanced",
    titleKey: "editor.advanced",
    icon: "mdi:cog-outline",
    fields: ["language", "tap_more_info"],
  },
];

// Every per-layout content key, for the whole-content reset.
const CONTENT_CONFIG_KEYS = [
  "dashboard_tiles",
  "hero_items",
  "compact_slots",
] as const;

/**
 * Keep a default row's outcome when the list or slot becomes the user's own:
 * the default tries an alternative and hides the rest, while an own list dashes
 * the rest. A row with an alternative needs nothing; the others are pinned to
 * hide, so no tile starts dashing just because the list was saved.
 */
function pinnedEmpty(entry: TileEntry): TileEntry {
  const item = tileItemKey(entry);
  if (item === undefined || !isBadgeItemKey(item)) return entry;
  if (itemHasAlternative(item)) return entry;
  if (typeof entry === "string") return { item: entry, empty: "hide" };
  if (isCatalogTile(entry)) {
    return entry.empty === undefined ? { ...entry, empty: "hide" } : entry;
  }
  return entry;
}

/** The one way a list or slot value is stored: on the first write, pin what
 * the default rows did, so saving changes no row's outcome. */
function firstWrite(entry: TileEntry, isDefaultRow: boolean): TileEntry {
  return isDefaultRow ? pinnedEmpty(entry) : entry;
}

// Compact slot positions, in display order, with their editor label keys.
const COMPACT_SLOTS = [
  { pos: "left", labelKey: "editor.slot_left" },
  { pos: "mid", labelKey: "editor.slot_mid" },
  { pos: "right", labelKey: "editor.slot_right" },
] as const;

/**
 * Visual config editor for sauna-card. Standard fields run through `ha-form`;
 * the active layout's tile list is edited in a custom section with drag + ▲▼
 * reordering, removal, an add picker, and reset (per section + whole card).
 * Returned by SaunaCard.getConfigElement().
 */
export class SaunaCardEditor extends LitElement {
  @property({ attribute: false }) hass?: Hass;

  @state() private _config: SaunaCardConfig = { type: "custom:sauna-card" };

  // Which panels are unfolded, by id. Held here rather than in each panel so a
  // panel stays as the user left it across re-renders and config changes.
  @state() private _open: Record<string, boolean> = {
    content: true,
    entity_map: true,
  };

  private _setOpen(id: string, expanded: boolean): void {
    this._open = { ...this._open, [id]: expanded };
  }

  setConfig(config: SaunaCardConfig): void {
    this._config = { ...config, type: config.type ?? "custom:sauna-card" };
  }

  private get _lang(): string {
    return detectLang(this.hass, this._config.language);
  }

  private get _manual(): boolean {
    return this._config.integration === "manual";
  }

  private _schema(): SchemaItem[] {
    const lang = this._lang;
    const layout = (this._config.layout ?? "status-dashboard") as SaunaLayout;
    const showMain = this._config.show_main !== false;
    // show_main does nothing in compact, and while it is off the settings it
    // governs have no effect either: only offer what is actually used.
    const mainHidden = layout !== "compact" && !showMain;
    return [
      { name: "name", selector: { text: {} } },
      {
        name: "integration",
        selector: {
          select: {
            mode: "dropdown",
            options: [
              {
                value: "harvia_sauna",
                label: t("editor.integration_harvia", lang),
              },
              {
                value: "manual",
                label: t("editor.integration_manual", lang),
              },
            ],
          },
        },
      },
      // The device picker is Harvia-specific; manual mapping uses its own
      // entity-map section instead (rendered between the two form halves).
      ...(this._manual
        ? []
        : [
            {
              name: "device_id",
              selector: { device: { integration: "harvia_sauna" } },
            },
          ]),
      {
        name: "layout",
        selector: {
          select: {
            mode: "dropdown",
            options: [
              {
                value: "status-dashboard",
                label: t("editor.layout_status_dashboard", lang),
              },
              { value: "compact", label: t("editor.layout_compact", lang) },
              {
                value: "thermostat-hero",
                label: t("editor.layout_thermostat_hero", lang),
              },
            ],
          },
        },
      },
      // Only layouts with a tile list have tiles to put icons on.
      ...(LAYOUT_TILES[layout]
        ? [{ name: "show_tile_icons", selector: { boolean: {} } }]
        : []),
      // The main-area switch and the status badge switch do nothing in compact.
      ...(layout === "compact"
        ? []
        : [
            { name: "show_main", selector: { boolean: {} } },
            { name: "show_status", selector: { boolean: {} } },
          ]),
      ...(mainHidden
        ? []
        : [
            {
              name: "controls",
              selector: {
                select: {
                  mode: "dropdown",
                  options: [
                    {
                      value: "power+temp",
                      label: t("editor.controls_power_temp", lang),
                    },
                    { value: "none", label: t("editor.controls_none", lang) },
                    { value: "power", label: t("editor.controls_power", lang) },
                  ],
                },
              },
            },
            {
              name: "buttons",
              selector: {
                select: {
                  multiple: true,
                  options: CONTROLS.map((c) => ({
                    value: c.key,
                    label: t(c.labelKey, lang),
                  })),
                },
              },
            },
            { name: "show_start_cost", selector: { boolean: {} } },
            { name: "show_presets", selector: { boolean: {} } },
            { name: "show_preheat", selector: { boolean: {} } },
          ]),
      {
        name: "remote_off_action",
        selector: {
          select: {
            mode: "dropdown",
            options: [
              {
                value: "disable_start",
                label: t("editor.remote_off_disable_start", lang),
              },
              {
                value: "compact",
                label: t("editor.remote_off_compact", lang),
              },
              {
                value: "compact_locked",
                label: t("editor.remote_off_compact_locked", lang),
              },
              {
                value: "hide_controls",
                label: t("editor.remote_off_hide_controls", lang),
              },
              { value: "lock", label: t("editor.remote_off_lock", lang) },
              { value: "none", label: t("editor.remote_off_none", lang) },
            ],
          },
        },
      },
      ...(mainHidden
        ? []
        : [
            { name: "show_heatup_graph", selector: { boolean: {} } },
            { name: "show_heatup_forecast", selector: { boolean: {} } },
            { name: "show_cooldown_graph", selector: { boolean: {} } },
            {
              name: "cooldown_target_temp",
              selector: {
                number: {
                  mode: "box",
                  step: 1,
                  unit_of_measurement: hassTempUnit(this.hass),
                },
              },
            },
            { name: "cooldown_include_heatup", selector: { boolean: {} } },
            { name: "include_heat_up", selector: { boolean: {} } },
          ]),
      ...(layout === "compact"
        ? []
        : [
            { name: "table", selector: { boolean: {} } },
            ...(this._config.table === true
              ? [
                  {
                    name: "table_period",
                    selector: {
                      select: {
                        mode: "dropdown",
                        options: (["month", "week"] as const).map((v) => ({
                          value: v,
                          label: t(`editor.table_period_${v}`, lang),
                        })),
                      },
                    },
                  },
                  {
                    name: "table_length",
                    selector: {
                      number: {
                        min: 1,
                        max: this._config.table_period === "week" ? 52 : 36,
                        step: 1,
                        mode: "box",
                      },
                    },
                  },
                  {
                    name: "table_columns",
                    selector: {
                      select: {
                        multiple: true,
                        reorder: true,
                        options: MONTH_COLUMNS.map((c) => ({
                          value: c,
                          label: t(`month_table.${c}`, lang),
                        })),
                      },
                    },
                  },
                ]
              : []),
          ]),
      { name: "tap_more_info", selector: { boolean: {} } },
      ...(this._hasAverageItem()
        ? [
            {
              name: "average_period",
              selector: {
                select: {
                  mode: "dropdown",
                  options: AVERAGE_PERIOD_CHOICES.map((v) => ({
                    value: v,
                    label: t(`editor.average_${v}`, lang),
                  })),
                },
              },
            },
          ]
        : []),
      { name: "cost_currency", selector: { text: {} } },
      { name: "show_cost_currency", selector: { boolean: {} } },
      {
        name: "cost_decimals",
        selector: { number: { min: 0, max: 10, step: 1, mode: "box" } },
      },
      {
        name: "language",
        selector: {
          select: {
            mode: "dropdown",
            options: [
              { value: "", label: t("editor.auto", lang) },
              ...this._languageCodes().map((l) => ({
                value: l,
                label: this._languageLabel(l, lang),
              })),
            ],
          },
        },
      },
    ];
  }

  /** Whether any layout's list holds an average item, so its period applies. */
  private _hasAverageItem(): boolean {
    const items = [
      ...(this._config.dashboard_tiles ?? DEFAULT_DASHBOARD_TILES),
      ...(this._config.hero_items ?? []),
      ...Object.values({
        ...DEFAULT_COMPACT_SLOTS,
        ...this._config.compact_slots,
      }),
    ];
    return items.some((e) => {
      const k = tileItemKey(e);
      return k !== undefined && averageKeyOfItem(k) !== undefined;
    });
  }

  private _languageCodes(): string[] {
    const current = this._config.language;
    if (current && !SUPPORTED_LOCALES.includes(current)) {
      return [...SUPPORTED_LOCALES, current];
    }
    return SUPPORTED_LOCALES;
  }

  /** Native language name in the UI language (e.g. "Svenska"), falling back to the code. */
  private _languageLabel(code: string, uiLang: string): string {
    try {
      return (
        new Intl.DisplayNames([uiLang], { type: "language" }).of(code) ?? code
      );
    } catch {
      return code;
    }
  }

  private _computeLabel = (schema: { name: string }): string =>
    t(LABEL_KEY[schema.name] ?? schema.name, this._lang);

  /** Merge a patch over the config and emit it; keys set to undefined are dropped. */
  private _emit(patch: Partial<SaunaCardConfig>): void {
    const next = { ...this._config, ...patch } as SaunaCardConfig;
    const patchRec = patch as Record<string, unknown>;
    const nextRec = next as unknown as Record<string, unknown>;
    for (const k of Object.keys(patch)) {
      if (patchRec[k] === undefined) delete nextRec[k];
    }
    this._config = next;
    this.dispatchEvent(
      new CustomEvent("config-changed", {
        detail: { config: next },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private _valueChanged(ev: CustomEvent): void {
    // ha-form round-trips only its schema keys; merge over config to preserve
    // everything else (the per-layout tile lists, the entity map).
    const value = (ev.detail as { value: Partial<SaunaCardConfig> }).value;
    const patch: Partial<SaunaCardConfig> = { ...value };
    // render() shows the default-on toggles at their real default; strip a
    // default-equal value back out so an unrelated edit doesn't bake the
    // defaults into the saved config (absent === default), keeping the config
    // minimal and letting a future default change still reach the user.
    const patchRec = patch as Record<string, unknown>;
    for (const key of DEFAULT_ON_BOOLEANS) {
      if (patchRec[key] === true) patchRec[key] = undefined;
    }
    // The months and columns fields show their defaults; an unchanged value
    // is not baked in.
    // Tile icons default off: only an explicit on is stored.
    if (patchRec.show_tile_icons === false) {
      patchRec.show_tile_icons = undefined;
    }
    if (patchRec.table_period === "month") {
      patchRec.table_period = undefined;
    }
    // The table's length is one key for both periods, and the form shows it
    // with the current period's default. ha-form sends the shown value back
    // even when nothing changed, so on a period switch an unchanged value is
    // kept only when it was an explicit, valid choice; otherwise it is
    // dropped and the new period's default applies. A value the new period
    // cannot hold is always dropped, also when the event carries only the
    // period key. The period is read from the form's value: the patch's own
    // key is already stripped above when it is the default.
    const prevPeriod = this._config.table_period === "week" ? "week" : "month";
    const newPeriod =
      (value.table_period ?? prevPeriod) === "week" ? "week" : "month";
    const maxLength = newPeriod === "week" ? 52 : 36;
    const defaultLength =
      newPeriod === "week"
        ? DEFAULT_MONTH_TABLE_WEEKS
        : DEFAULT_MONTH_TABLE_MONTHS;
    const explicit = this._config.table_length;
    const shown =
      explicit ??
      (prevPeriod === "week"
        ? DEFAULT_MONTH_TABLE_WEEKS
        : DEFAULT_MONTH_TABLE_MONTHS);
    const sent = patchRec.table_length as number | undefined;
    const length = sent ?? explicit;
    if (
      length !== undefined &&
      (sent !== undefined || newPeriod !== prevPeriod)
    ) {
      // A partial event (only the period key) carries no length: it is the
      // one the form showed, so it counts as unchanged too.
      const unchanged =
        sent === undefined ? newPeriod !== prevPeriod : sent === shown;
      const keptByChoice = unchanged && explicit !== undefined;
      if (
        length < 1 ||
        length > maxLength ||
        (length === defaultLength && !keptByChoice) ||
        (!keptByChoice && sent === shown && newPeriod !== prevPeriod)
      ) {
        patchRec.table_length = undefined;
      }
    }
    if (
      Array.isArray(patchRec.table_columns) &&
      patchRec.table_columns.length === DEFAULT_MONTH_TABLE_COLUMNS.length &&
      patchRec.table_columns.every(
        (c, i) => c === DEFAULT_MONTH_TABLE_COLUMNS[i],
      )
    ) {
      patchRec.table_columns = undefined;
    }
    // All buttons selected is the default (absent); an empty list is kept.
    if (
      Array.isArray(patchRec.buttons) &&
      CONTROLS.every((c) => (patchRec.buttons as unknown[]).includes(c.key))
    ) {
      patchRec.buttons = undefined;
    }
    const was = this._config.integration;
    if (value.integration === "manual" && was !== "manual") {
      // Switching to manual: seed an (empty) map and drop the Harvia device id.
      patch.entity_map = this._config.entity_map ?? {};
      patch.device_id = undefined;
    } else if (
      value.integration &&
      value.integration !== "manual" &&
      was === "manual"
    ) {
      // Switching back to an auto integration: the manual map no longer applies.
      patch.entity_map = undefined;
    }
    this._emit(patch);
  }

  // ---- manual entity-map section ----

  private get _entityMap(): Record<string, string> {
    return this._config.entity_map ?? {};
  }

  private _setMapEntity(key: string, entityId: string): void {
    const map = { ...this._entityMap };
    if (entityId) map[key] = entityId;
    else map[key] = "";
    this._emit({ entity_map: map });
  }

  private _toggleMapKey(key: string, checked: boolean): void {
    const map = { ...this._entityMap };
    if (checked) {
      if (!(key in map)) map[key] = "";
    } else {
      delete map[key];
    }
    this._emit({ entity_map: map });
  }

  private _manualSection(): TemplateResult | typeof nothing {
    if (!this._manual) return nothing;
    const lang = this._lang;
    const map = this._entityMap;
    // Part of the source, so it sits right under it, unfolded at first.
    return renderPanel({
      title: t("editor.entity_map", lang),
      icon: "mdi:link-variant",
      expanded: this._open.entity_map === true,
      onToggle: (v) => this._setOpen("entity_map", v),
      content: html`<div class="hint">${t("editor.entity_map_hint", lang)}</div>
        <div class="maprows">
          ${MANUAL_ENTITY_CATALOG.map((spec) => {
            const checked = spec.key in map;
            return html`<div class="maprow">
              <label class="mapcheck">
                <input
                  type="checkbox"
                  .checked=${checked}
                  @change=${(e: Event) =>
                    this._toggleMapKey(
                      spec.key,
                      (e.target as HTMLInputElement).checked,
                    )}
                />
                <span class="maplabel">${t(spec.labelKey, lang)}</span>
              </label>
              ${checked
                ? html`<ha-entity-picker
                    .hass=${this.hass}
                    .value=${map[spec.key] || ""}
                    .includeDomains=${spec.domains}
                    .allowCustomEntity=${true}
                    allow-custom-entity
                    aria-label=${t(spec.labelKey, lang)}
                    @value-changed=${(e: CustomEvent) =>
                      this._setMapEntity(
                        spec.key,
                        (e.detail as { value: string }).value,
                      )}
                  ></ha-entity-picker>`
                : nothing}
            </div>`;
          })}
        </div>`,
    });
  }

  // ---- tile list section ----

  private get _activeSpec(): TileSpec | undefined {
    const layout = (this._config.layout ?? "status-dashboard") as SaunaLayout;
    return LAYOUT_TILES[layout];
  }

  private _list(spec: TileSpec): TileEntry[] {
    const raw = this._config[spec.configKey] ?? spec.defaults;
    return raw.filter((e) => {
      const item = tileItemKey(e);
      return item !== undefined ? isBadgeItemKey(item) : isCustomTile(e);
    });
  }

  private _setList(spec: TileSpec, list: TileEntry[]): void {
    // The first edit turns the default list into the user's own, which changes
    // the rule for a row without a value. Pin each default row; a row the user
    // just added follows the own list's rule, since it is exactly the tile #77
    // exists to keep visible.
    const first = this._config[spec.configKey] === undefined;
    const defaults = new Set<string>(spec.defaults);
    this._emit({
      [spec.configKey]: first
        ? list.map((e) => {
            const item = tileItemKey(e);
            return firstWrite(e, item !== undefined && defaults.has(item));
          })
        : list,
    } as Partial<SaunaCardConfig>);
  }

  private _move(spec: TileSpec, i: number, dir: -1 | 1): void {
    const list = [...this._list(spec)];
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    this._setList(spec, list);
  }

  private _remove(spec: TileSpec, i: number): void {
    const list = [...this._list(spec)];
    list.splice(i, 1);
    this._setList(spec, list);
  }

  private _add(spec: TileSpec, key: string): void {
    if (!isBadgeItemKey(key)) return;
    this._setList(spec, [...this._list(spec), key]);
  }

  private _itemMoved(spec: TileSpec, oldIndex: number, newIndex: number): void {
    const list = [...this._list(spec)];
    const [moved] = list.splice(oldIndex, 1);
    list.splice(newIndex, 0, moved);
    this._setList(spec, list);
  }

  private _resetSection(spec: TileSpec): void {
    this._emit({ [spec.configKey]: undefined } as Partial<SaunaCardConfig>);
  }

  private _resetAll(): void {
    const patch: Record<string, undefined> = {};
    for (const k of CONTENT_CONFIG_KEYS) patch[k] = undefined;
    this._emit(patch as Partial<SaunaCardConfig>);
  }

  // ---- compact slots section ----

  private _setSlot(pos: "left" | "mid" | "right", value: TileEntry): void {
    // Store only the slot that changed: an untouched slot keeps its default.
    // The first write pins the default row, so choosing the default's own mode
    // (Hide) is kept instead of flipping the slot to the own-list dash.
    const first = this._config.compact_slots?.[pos] === undefined;
    this._emit({
      compact_slots: {
        ...this._config.compact_slots,
        [pos]: firstWrite(
          value,
          first &&
            tileItemKey(value) === tileItemKey(DEFAULT_COMPACT_SLOTS[pos]),
        ),
      },
    });
  }

  private _resetCompact(): void {
    this._emit({ compact_slots: undefined });
  }

  private _slotsSection(): TemplateResult | typeof nothing {
    if ((this._config.layout ?? "status-dashboard") !== "compact") {
      return nothing;
    }
    const lang = this._lang;
    const slots = { ...DEFAULT_COMPACT_SLOTS, ...this._config.compact_slots };
    return html`<div>
      <div class="sec-head">
        <span class="title">${t("editor.tiles_compact", lang)}</span>
        <button
          type="button"
          class="reset"
          @click=${() => this._resetCompact()}
        >
          <ha-icon icon="mdi:restore"></ha-icon>${t("editor.reset", lang)}
        </button>
      </div>
      ${COMPACT_SLOTS.map((slot) => {
        const cur = slots[slot.pos] || "none";
        return html`<div class="slotrow">
          <span class="slotlabel">${t(slot.labelKey, lang)}</span>
          ${renderTileList({
            hass: this.hass,
            lang,
            max: 1,
            keepSelect: true,
            entries: cur === "none" ? [] : [cur],
            defaultEmpty: fallbackFor(
              this._config.compact_slots?.[slot.pos] !== undefined,
            ),
            specials: [
              { value: "none", label: t("editor.slot_none", lang) },
              { value: "name", label: t("editor.slot_name", lang) },
            ],
            onChange: (next) => this._setSlot(slot.pos, next[0] ?? "none"),
          })}
        </div>`;
      })}
    </div>`;
  }

  // ---- cost sensors section ----

  private _setCostEntities(next: CostEntities): void {
    this._emit({
      cost_entities: Object.keys(next).length ? next : undefined,
    });
  }

  private _costSection(): TemplateResult {
    return renderCostEntities(
      this.hass,
      this._config.cost_entities ?? {},
      this._lang,
      (next) => this._setCostEntities(next),
      {
        expanded: this._open.cost_entities === true,
        onToggle: (v) => this._setOpen("cost_entities", v),
      },
    );
  }

  // ---- own sensors for sessions, energy and time ----

  private _setPeriodicEntities(
    key: "session_entities" | "energy_entities" | "time_entities",
    next: Record<string, string>,
  ): void {
    this._emit({
      [key]: Object.keys(next).length ? (next as PeriodicEntities) : undefined,
    } as Partial<SaunaCardConfig>);
  }

  private _periodicSections(): TemplateResult {
    return html`${renderEntityMapSection({
      titleKey: "editor.session_entities",
      hintKey: "editor.session_entities_hint",
      rows: SESSION_MAP_ROWS,
      map: this._config.session_entities ?? {},
      hass: this.hass,
      lang: this._lang,
      onChange: (next) => this._setPeriodicEntities("session_entities", next),
      expanded: this._open.session_entities === true,
      onToggle: (v) => this._setOpen("session_entities", v),
    })}
    ${renderEntityMapSection({
      titleKey: "editor.energy_entities",
      hintKey: "editor.energy_entities_hint",
      rows: ENERGY_MAP_ROWS,
      map: this._config.energy_entities ?? {},
      hass: this.hass,
      lang: this._lang,
      onChange: (next) => this._setPeriodicEntities("energy_entities", next),
      expanded: this._open.energy_entities === true,
      onToggle: (v) => this._setOpen("energy_entities", v),
    })}
    ${renderEntityMapSection({
      titleKey: "editor.time_entities",
      hintKey: "editor.time_entities_hint",
      rows: TIME_MAP_ROWS,
      map: this._config.time_entities ?? {},
      hass: this.hass,
      lang: this._lang,
      onChange: (next) => this._setPeriodicEntities("time_entities", next),
      expanded: this._open.time_entities === true,
      onToggle: (v) => this._setOpen("time_entities", v),
    })}`;
  }

  private _tilesSection(): TemplateResult | typeof nothing {
    const spec = this._activeSpec;
    if (!spec) return nothing;
    const lang = this._lang;
    return html`<div>
      <div class="sec-head">
        <span class="title">${t(spec.titleKey, lang)}</span>
        <button
          type="button"
          class="reset"
          @click=${() => this._resetSection(spec)}
        >
          <ha-icon icon="mdi:restore"></ha-icon>${t("editor.reset", lang)}
        </button>
      </div>
      ${renderTileList({
        hass: this.hass,
        lang,
        entries: this._list(spec),
        defaultEmpty: fallbackFor(this._config[spec.configKey] !== undefined),
        onChange: (next) => this._setList(spec, next),
        onAdd: (key) => this._add(spec, key),
        onMove: (i, dir) => this._move(spec, i, dir),
        onRemove: (i) => this._remove(spec, i),
        onMoved: (oldIndex, newIndex) =>
          this._itemMoved(spec, oldIndex, newIndex),
      })}
      <div class="hint">${t("editor.tiles_hint", lang)}</div>
    </div>`;
  }

  // ---- panels ----

  /** One ha-form over the given fields, or nothing when none of them is shown. */
  private _form(
    schema: readonly SchemaItem[],
    data: Record<string, unknown>,
    names: readonly string[],
  ): TemplateResult | typeof nothing {
    const items = pickFields(schema, names);
    if (!items.length) return nothing;
    return html`<ha-form
      .hass=${this.hass}
      .data=${data}
      .schema=${items}
      .computeLabel=${this._computeLabel}
      @value-changed=${this._valueChanged}
    ></ha-form>`;
  }

  /** The sections a panel holds besides its form fields. */
  private _panelSections(id: PanelId): { before: unknown[]; after: unknown[] } {
    const lang = this._lang;
    switch (id) {
      case "content":
        return {
          before: [this._tilesSection(), this._slotsSection()],
          after: [
            html`<div class="foot">
              <button type="button" class="reset-all" @click=${this._resetAll}>
                ${t("editor.reset_all", lang)}
              </button>
            </div>`,
          ],
        };
      case "costs":
        return { before: [], after: [this._costSection()] };
      case "own_sensors":
        return { before: [this._periodicSections()], after: [] };
      case "advanced":
        return {
          before: [],
          after: [
            html`<div class="hint">${t("editor.advanced_hint", lang)}</div>`,
            renderAdvancedToggles(this.hass, this._config, lang, (patch) =>
              this._emit(patch),
            ),
            html`<div class="version-info">
              ${t("editor.card_version", lang)}: ${__VERSION__}
            </div>`,
          ],
        };
      default:
        return { before: [], after: [] };
    }
  }

  override render(): TemplateResult | typeof nothing {
    if (!this.hass) return nothing;
    // Pre-select Harvia in the source dropdown when no integration is set yet
    // (auto-detected configs omit it), so the select never shows blank.
    const data = {
      ...this._config,
      integration: this._config.integration || "harvia_sauna",
      // Reflect the default (disable_start) so the dropdown never shows blank.
      remote_off_action: this._config.remote_off_action ?? "disable_start",
      // Reflect the real (on) defaults so a fresh card's toggles aren't shown
      // off just because the keys are absent (ha-form renders undefined as off).
      show_main: this._config.show_main ?? true,
      show_status: this._config.show_status ?? true,
      show_presets: this._config.show_presets ?? true,
      show_heatup_graph: this._config.show_heatup_graph ?? true,
      show_heatup_forecast: this._config.show_heatup_forecast ?? true,
      show_cooldown_graph: this._config.show_cooldown_graph ?? true,
      cooldown_include_heatup: this._config.cooldown_include_heatup ?? true,
      include_heat_up: this._config.include_heat_up ?? true,
      tap_more_info: this._config.tap_more_info ?? true,
      show_start_cost: this._config.show_start_cost ?? true,
      table_period: this._config.table_period ?? "month",
      table_length:
        this._config.table_length ??
        (this._config.table_period === "week"
          ? DEFAULT_MONTH_TABLE_WEEKS
          : DEFAULT_MONTH_TABLE_MONTHS),
      table_columns: this._config.table_columns?.length
        ? this._config.table_columns
        : [...DEFAULT_MONTH_TABLE_COLUMNS],
      show_cost_currency: this._config.show_cost_currency ?? true,
      buttons: this._config.buttons ?? CONTROLS.map((c) => c.key),
    };
    const schema = this._schema();
    const lang = this._lang;
    // The source and its device (or, for manual, its entity map) come first,
    // then the layout; everything else sits in foldable panels below.
    return html`${this._form(schema, data, TOP_FIELDS)}${this._manualSection()}
    ${this._form(schema, data, LAYOUT_FIELDS)}
    ${PANELS.map((panel) => {
      const { before, after } = this._panelSections(panel.id);
      const form = this._form(schema, data, panel.fields);
      const parts = [...before, form, ...after].filter((p) => p !== nothing);
      if (!parts.length) return nothing;
      return renderPanel({
        title: t(panel.titleKey, lang),
        icon: panel.icon,
        expanded: this._open[panel.id] === true,
        onToggle: (v) => this._setOpen(panel.id, v),
        content: parts,
      });
    })}
    ${panelLoader()}`;
  }

  static override styles = [
    tileListStyles,
    entityMapStyles,
    panelStyles,
    css`
      .sec-head {
        display: flex;
        align-items: center;
        gap: 10px;
        margin-bottom: 8px;
      }
      .sec-head .title {
        flex: 1;
        font-weight: 500;
      }
      .reset {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font: inherit;
        font-size: 0.72rem;
        padding: 4px 10px;
        border-radius: 999px;
        border: 1px solid var(--divider-color);
        background: transparent;
        color: var(--secondary-text-color);
        cursor: pointer;
      }
      .reset:hover {
        color: var(--primary-text-color);
        border-color: var(--primary-color);
      }
      .reset ha-icon {
        --mdc-icon-size: 16px;
      }
      .version-info {
        font-size: 0.8rem;
        color: var(--secondary-text-color);
      }
      .slotrow {
        display: flex;
        align-items: center;
        gap: 10px;
        margin: 6px 0;
      }
      .slotrow .slotlabel {
        width: 5.5em;
        font-size: 0.85rem;
        color: var(--secondary-text-color);
      }
      .slotrow select {
        flex: 1;
        background: var(--secondary-background-color);
        border: 1px solid var(--divider-color);
        border-radius: 8px;
        padding: 8px 10px;
        color: var(--primary-text-color);
        font: inherit;
      }
      .sec-head ~ .hint {
        margin-top: 8px;
      }
      .foot {
        display: flex;
        justify-content: flex-end;
      }
      .reset-all {
        font: inherit;
        font-weight: 500;
        padding: 8px 14px;
        border-radius: 8px;
        border: 1px solid var(--error-color);
        background: transparent;
        color: var(--error-color);
        cursor: pointer;
      }
    `,
  ];
}

if (!customElements.get("sauna-card-editor")) {
  customElements.define("sauna-card-editor", SaunaCardEditor);
}

declare global {
  interface HTMLElementTagNameMap {
    "sauna-card-editor": SaunaCardEditor;
  }
}
