import { LitElement, html, css, nothing, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import type {
  CostEntities,
  Hass,
  PeriodicEntities,
  SaunaBadgeConfig,
  TileEntry,
} from "./types";
import { detectLang, t, SUPPORTED_LOCALES } from "./i18n";
import { MANUAL_ENTITY_CATALOG } from "./adapters/manual";
import { renderAdvancedToggles } from "./editor/advanced-toggles";
import { AVERAGE_PERIOD_CHOICES, averageKeyOfItem } from "./utils/averages";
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
import { tileEntry, tileItemKey } from "./utils/tile-entries";
import {
  dropFormDefaults,
  withFormDefaults,
  type FormDefaults,
} from "./editor/form-defaults";
import { DEFAULT_ITEMS } from "./sauna-badge";

// Each form field with a default, shown at it while absent and never stored
// when equal to it (see form-defaults).
const FORM_DEFAULTS: FormDefaults = {
  content: "primary",
  average_period: "total",
  include_heat_up: true,
  visual: "chip",
  show_label: false,
  label_position: "right",
  scale: 1,
  show_cost_currency: true,
  cost_decimals: 0,
  language: "",
};

// What the badge shows while single_item is unset.
const DEFAULT_SINGLE_ITEM = "current_temp";

interface SchemaItem {
  name: string;
  selector: Record<string, unknown>;
}

// Field name → i18n label key.
const LABEL_KEY: Record<string, string> = {
  name: "editor.name",
  integration: "editor.integration",
  device_id: "editor.device",
  content: "editor.content",
  visual: "editor.visual",
  single_item: "editor.item",
  items: "editor.items",
  show_label: "editor.show_label",
  include_heat_up: "editor.include_heat_up",
  label_position: "editor.label_position",
  scale: "editor.scale",
  cost_currency: "editor.cost_currency",
  show_cost_currency: "editor.show_cost_currency",
  cost_decimals: "editor.cost_decimals",
  average_period: "editor.average_period",
  language: "editor.language",
};

// Option order: default first, then alphabetical (see config-option style).
const CONTENT_OPTIONS = ["primary", "row", "single"] as const;
const VISUAL_OPTIONS = [
  "chip",
  "icon",
  "ring",
  "ring_icon",
  "ring_value",
  "value",
] as const;

// The card editor's layout in small: source, device and content first, then
// foldable panels. Every schema field sits in exactly one of these groups.
const TOP_FIELDS = ["name", "integration", "device_id"];
const CONTENT_FIELDS = ["content"];
const CONTENT_EXTRA_FIELDS = ["average_period", "include_heat_up"];

type PanelId = "appearance" | "costs" | "own_sensors" | "advanced";

const PANELS: ReadonlyArray<{
  id: PanelId;
  titleKey: string;
  icon: string;
  fields: readonly string[];
}> = [
  {
    id: "appearance",
    titleKey: "editor.visual",
    icon: "mdi:palette-outline",
    fields: ["visual", "show_label", "label_position", "scale"],
  },
  {
    id: "costs",
    titleKey: "editor.panel_costs",
    icon: "mdi:cash-multiple",
    fields: ["cost_currency", "show_cost_currency", "cost_decimals"],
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
    fields: ["language"],
  },
];

/**
 * Visual config editor for sauna-badge, built on `ha-form`. The schema is built
 * from the current config so content-dependent fields (single item, row items,
 * label position) appear only when relevant. Returned by
 * SaunaBadge.getConfigElement().
 */
export class SaunaBadgeEditor extends LitElement {
  @property({ attribute: false }) hass?: Hass;

  @state() private _config: SaunaBadgeConfig = { type: "custom:sauna-badge" };

  // Which panels are unfolded, by id; held here so a panel stays as the user
  // left it across re-renders and config changes.
  @state() private _open: Record<string, boolean> = { entity_map: true };

  private _setOpen(id: string, expanded: boolean): void {
    this._open = { ...this._open, [id]: expanded };
  }

  setConfig(config: SaunaBadgeConfig): void {
    this._config = { ...config, type: config.type ?? "custom:sauna-badge" };
  }

  private get _lang(): string {
    return detectLang(this.hass, this._config.language);
  }

  private get _manual(): boolean {
    return this._config.integration === "manual";
  }

  private _schema(): SchemaItem[] {
    const lang = this._lang;
    const schema: SchemaItem[] = [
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
      ...(this._manual
        ? []
        : [
            {
              name: "device_id",
              selector: { device: { integration: "harvia_sauna" } },
            },
          ]),
      {
        name: "content",
        selector: {
          select: {
            mode: "dropdown",
            options: CONTENT_OPTIONS.map((v) => ({
              value: v,
              label: t(`editor.content_${v}`, lang),
            })),
          },
        },
      },
      {
        name: "visual",
        selector: {
          select: {
            mode: "dropdown",
            options: VISUAL_OPTIONS.map((v) => ({
              value: v,
              label: t(`editor.visual_${v}`, lang),
            })),
          },
        },
      },
    ];

    schema.push({ name: "include_heat_up", selector: { boolean: {} } });
    schema.push({ name: "show_label", selector: { boolean: {} } });
    if (this._config.show_label) {
      schema.push({
        name: "label_position",
        selector: {
          select: {
            mode: "dropdown",
            options: [
              { value: "right", label: t("editor.label_right", lang) },
              { value: "below", label: t("editor.label_below", lang) },
            ],
          },
        },
      });
    }

    schema.push({
      name: "scale",
      selector: { number: { min: 0.5, max: 3, step: 0.1, mode: "slider" } },
    });
    if (this._hasAverageItem()) {
      schema.push({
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
      });
    }
    schema.push({ name: "cost_currency", selector: { text: {} } });
    schema.push({ name: "show_cost_currency", selector: { boolean: {} } });
    schema.push({
      name: "cost_decimals",
      selector: { number: { min: 0, max: 10, step: 1, mode: "box" } },
    });
    schema.push({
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
    });

    return schema;
  }

  /** Whether the shown items include an average, so its period applies. */
  private _hasAverageItem(): boolean {
    const items =
      this._config.content === "single"
        ? [this._config.single_item]
        : this._config.content === "row"
          ? this._rowEntries()
          : [];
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
  private _emit(patch: Partial<SaunaBadgeConfig>): void {
    const next = { ...this._config, ...patch } as SaunaBadgeConfig;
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
    // ha-form only round-trips the keys it knows from the current schema, so
    // merge over the config to preserve everything else (the entity map and
    // fields hidden by the current content mode).
    const value = (ev.detail as { value: Partial<SaunaBadgeConfig> }).value;
    const patch: Partial<SaunaBadgeConfig> = { ...value };
    // render() shows every absent field at its default; a default-equal
    // value is dropped again, so no edit writes a default into the config.
    const patchRec = patch as Record<string, unknown>;
    dropFormDefaults(patchRec, FORM_DEFAULTS);
    // The source shows Harvia while absent (auto-detect); only that shown,
    // unchanged value is not written. An explicit Harvia is kept.
    if (
      patchRec.integration === "harvia_sauna" &&
      this._config.integration === undefined
    ) {
      patchRec.integration = undefined;
    }
    const was = this._config.integration;
    if (value.integration === "manual" && was !== "manual") {
      patch.entity_map = this._config.entity_map ?? {};
      patch.device_id = undefined;
    } else if (
      value.integration &&
      value.integration !== "manual" &&
      was === "manual"
    ) {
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
    map[key] = entityId || "";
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

  // ---- tile entries ----

  /** The row's entries as the badge shows them: its default items while the
   * list is unset or holds nothing it can show. */
  private _rowEntries(): TileEntry[] {
    const entries = (this._config.items ?? []).filter(
      (e): e is TileEntry => tileEntry(e) !== undefined,
    );
    return entries.length ? entries : [...DEFAULT_ITEMS];
  }

  /** The single item or the row's items: one shared list editor, so a custom
   * sensor can be added, renamed, re-iconed, moved and removed. */
  private _tilesSection(): TemplateResult | typeof nothing {
    const lang = this._lang;
    const content = this._config.content ?? "primary";
    if (content === "single") {
      const entries = [
        tileEntry(this._config.single_item ?? DEFAULT_SINGLE_ITEM),
      ].filter((e): e is TileEntry => e !== undefined);
      return html`<div class="tiles-single">
        <div class="title">${t("editor.item", lang)}</div>
        ${renderTileList({
          hass: this.hass,
          lang,
          max: 1,
          keepSelect: true,
          entries,
          onChange: (next) => this._emit({ single_item: next[0] }),
        })}
      </div>`;
    }
    if (content === "row") {
      const entries = this._rowEntries();
      return html`<div class="tiles-row">
        <div class="title">${t("editor.items", lang)}</div>
        ${renderTileList({
          hass: this.hass,
          lang,
          entries,
          onChange: (next) =>
            this._emit({ items: next.length ? next : undefined }),
        })}
      </div>`;
    }
    return nothing;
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

  private _setPeriodicEntities(
    key: "session_entities" | "energy_entities" | "time_entities",
    next: Record<string, string>,
  ): void {
    this._emit({
      [key]: Object.keys(next).length ? (next as PeriodicEntities) : undefined,
    } as Partial<SaunaBadgeConfig>);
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
  private _panelSections(id: PanelId): unknown[] {
    const lang = this._lang;
    switch (id) {
      case "costs":
        return [this._costSection()];
      case "own_sensors":
        return [this._periodicSections()];
      case "advanced":
        return [
          html`<div class="hint">${t("editor.advanced_hint", lang)}</div>`,
          renderAdvancedToggles(this.hass, this._config, lang, (patch) =>
            this._emit(patch),
          ),
          html`<div class="version-info">
            ${t("editor.badge_version", lang)}: ${__VERSION__}
          </div>`,
        ];
      default:
        return [];
    }
  }

  override render(): TemplateResult | typeof nothing {
    if (!this.hass) return nothing;
    const data = {
      ...withFormDefaults(this._config, FORM_DEFAULTS),
      // Pre-select Harvia while no integration is set (auto-detect).
      integration: this._config.integration || "harvia_sauna",
    };
    const schema = this._schema();
    const lang = this._lang;
    // Source, device (or the manual entity map) and content first; the rest
    // sits in foldable panels below.
    return html`${this._form(schema, data, TOP_FIELDS)}${this._manualSection()}
    ${this._form(schema, data, CONTENT_FIELDS)}${this._tilesSection()}
    ${this._form(schema, data, CONTENT_EXTRA_FIELDS)}
    ${PANELS.map((panel) => {
      const form = this._form(schema, data, panel.fields);
      const parts = [form, ...this._panelSections(panel.id)].filter(
        (p) => p !== nothing,
      );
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
      .title {
        font-weight: 500;
        margin-bottom: 8px;
      }
      .version-info {
        font-size: 0.8rem;
        color: var(--secondary-text-color);
      }
    `,
  ];
}

if (!customElements.get("sauna-badge-editor")) {
  customElements.define("sauna-badge-editor", SaunaBadgeEditor);
}

declare global {
  interface HTMLElementTagNameMap {
    "sauna-badge-editor": SaunaBadgeEditor;
  }
}
