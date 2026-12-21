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
  renderCostEntities,
  renderEntityMapSection,
} from "./editor/cost-entities";
import { renderTileList, tileListStyles } from "./editor/tile-list";
import { tileEntry, tileItemKey } from "./utils/tile-entries";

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

/**
 * Visual config editor for sauna-badge, built on `ha-form`. The schema is built
 * from the current config so content-dependent fields (single item, row items,
 * label position) appear only when relevant. Returned by
 * SaunaBadge.getConfigElement().
 */
export class SaunaBadgeEditor extends LitElement {
  @property({ attribute: false }) hass?: Hass;

  @state() private _config: SaunaBadgeConfig = { type: "custom:sauna-badge" };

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
          ? (this._config.items ?? [])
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
    // Foldable, open by default. Native <details> keeps its own open state.
    return html`<details class="section mapfold" open>
      <summary class="mapsummary">${t("editor.entity_map", lang)}</summary>
      <div class="hint">${t("editor.entity_map_hint", lang)}</div>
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
      </div>
    </details>`;
  }

  // ---- tile entries ----

  /** The single item or the row's items: one shared list editor, so a custom
   * sensor can be added, renamed, re-iconed, moved and removed. */
  private _tilesSection(): TemplateResult | typeof nothing {
    const lang = this._lang;
    const content = this._config.content ?? "primary";
    if (content === "single") {
      const entries = [tileEntry(this._config.single_item)].filter(
        (e): e is TileEntry => e !== undefined,
      );
      return html`<div class="section tiles-single">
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
      const entries = (this._config.items ?? []).filter(
        (e): e is TileEntry => tileEntry(e) !== undefined,
      );
      return html`<div class="section tiles-row">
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
    })}
    ${renderEntityMapSection({
      titleKey: "editor.energy_entities",
      hintKey: "editor.energy_entities_hint",
      rows: ENERGY_MAP_ROWS,
      map: this._config.energy_entities ?? {},
      hass: this.hass,
      lang: this._lang,
      onChange: (next) => this._setPeriodicEntities("energy_entities", next),
    })}
    ${renderEntityMapSection({
      titleKey: "editor.time_entities",
      hintKey: "editor.time_entities_hint",
      rows: TIME_MAP_ROWS,
      map: this._config.time_entities ?? {},
      hass: this.hass,
      lang: this._lang,
      onChange: (next) => this._setPeriodicEntities("time_entities", next),
    })}`;
  }

  // ---- advanced section ----

  /** Folded-by-default section with the version banner toggle, debug toggle and
   * the build-version readout. */
  private _advancedSection(): TemplateResult {
    const lang = this._lang;
    const cfg = this._config;
    return html`<details class="section advfold">
      <summary>${t("editor.advanced", lang)}</summary>
      <div class="hint">${t("editor.advanced_hint", lang)}</div>
      ${renderAdvancedToggles(this.hass, cfg, lang, (patch) =>
        this._emit(patch),
      )}
      <div class="version-info">
        ${t("editor.badge_version", lang)}: ${__VERSION__}
      </div>
    </details>`;
  }

  override render(): TemplateResult | typeof nothing {
    if (!this.hass) return nothing;
    const data = {
      ...this._config,
      integration: this._config.integration || "harvia_sauna",
      show_cost_currency: this._config.show_cost_currency ?? true,
      include_heat_up: this._config.include_heat_up ?? true,
    };
    // Split the form at the source picker so the manual entity-map section can
    // sit directly under it (ha-form renders its schema as one contiguous block).
    const schema = this._schema();
    const cut = schema.findIndex((s) => s.name === "integration") + 1;
    const top = schema.slice(0, cut);
    const rest = schema.slice(cut);
    return html`<ha-form
        .hass=${this.hass}
        .data=${data}
        .schema=${top}
        .computeLabel=${this._computeLabel}
        @value-changed=${this._valueChanged}
      ></ha-form>
      ${this._manualSection()} ${this._costSection()}
      ${this._periodicSections()}
      <ha-form
        .hass=${this.hass}
        .data=${data}
        .schema=${rest}
        .computeLabel=${this._computeLabel}
        @value-changed=${this._valueChanged}
      ></ha-form>
      ${this._tilesSection()}${this._advancedSection()}`;
  }

  static override styles = [
    tileListStyles,
    css`
      .section {
        margin-top: 16px;
      }
      .section .title {
        font-weight: 600;
        margin-bottom: 4px;
      }
      .mapfold {
        /* Space before the next form half, kept whether expanded or folded. */
        margin-bottom: 16px;
      }
      .mapfold > summary,
      .advfold > summary {
        font-weight: 600;
        cursor: pointer;
        list-style-position: inside;
        user-select: none;
        padding: 2px 0;
        margin-bottom: 4px;
      }
      .advfold ha-form {
        display: block;
        margin-top: 6px;
      }
      .version-info {
        font-size: 0.72rem;
        color: var(--secondary-text-color);
        margin-top: 10px;
      }
      .hint {
        font-size: 0.72rem;
        color: var(--secondary-text-color);
        margin-bottom: 8px;
      }
      .maprows {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .maprow {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
      }
      .mapcheck {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        width: 11em;
        flex-shrink: 0;
        cursor: pointer;
      }
      .maplabel {
        font-size: 0.9rem;
      }
      .maprow ha-entity-picker {
        flex: 1;
        min-width: 14em;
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
