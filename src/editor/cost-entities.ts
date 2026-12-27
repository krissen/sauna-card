// Entity-map pickers shared by the card and badge editors: one row per figure,
// in a nested panel that is folded until the user opens it. A period left empty is read from the
// total's recorder statistics. Also the manual source's entity map and the
// source rules both editors apply.

import { css, html, nothing, type TemplateResult } from "lit";
import type { CostEntities, CostKey, Hass } from "../types";
import { COST_KEYS } from "../utils/costs";
import { BADGE_ITEMS, type BadgeItemKey } from "../status";
import { t } from "../i18n";
import { renderPanel } from "./panel";
import { MANUAL_ENTITY_CATALOG } from "../adapters/manual";

/** The catalog item key for a cost figure ("month" → "cost_month"). */
export function costItemKey(key: CostKey): BadgeItemKey {
  return `cost_${key}` as BadgeItemKey;
}

/** One row of an entity-map section: the map key and the label to show. */
export interface EntityMapRow {
  key: string;
  labelKey: string;
}

export interface EntityMapSectionOptions {
  titleKey: string;
  hintKey: string;
  /** Extra class on the rows, for family-specific styling. */
  className?: string;
  /** Whether the section is unfolded; the editor holds this state. */
  expanded: boolean;
  onToggle: (expanded: boolean) => void;
  rows: readonly EntityMapRow[];
  map: Record<string, string | undefined>;
  hass?: Hass;
  lang: string;
  onChange: (next: Record<string, string>) => void;
}

/**
 * A foldable section of entity pickers, one row per figure. Emits the whole map
 * on every change, with an emptied row removed from it.
 */
export function renderEntityMapSection(
  o: EntityMapSectionOptions,
): TemplateResult {
  return renderPanel({
    title: t(o.titleKey, o.lang),
    expanded: o.expanded,
    onToggle: o.onToggle,
    content: html`<div class="hint">${t(o.hintKey, o.lang)}</div>
      <div class="maprows ${o.className ?? ""}">
        ${o.rows.map(
          (row) =>
            html`<div class="maprow">
              <span class="maplabel">${t(row.labelKey, o.lang)}</span>
              <ha-entity-picker
                aria-label=${t(row.labelKey, o.lang)}
                .hass=${o.hass}
                .value=${o.map[row.key] ?? ""}
                .allowCustomEntity=${true}
                allow-custom-entity
                @value-changed=${(e: CustomEvent) => {
                  const value = (e.detail as { value?: string }).value ?? "";
                  const next = { ...o.map } as Record<string, string>;
                  if (value) next[row.key] = value;
                  else delete next[row.key];
                  o.onChange(next);
                }}
              ></ha-entity-picker>
            </div>`,
        )}
      </div>`,
  });
}

/** The cost sensor section, kept as its own entry point for the editors. */
export function renderCostEntities(
  hass: Hass | undefined,
  map: CostEntities,
  lang: string,
  onChange: (next: CostEntities) => void,
  fold: { expanded: boolean; onToggle: (expanded: boolean) => void },
): TemplateResult {
  return renderEntityMapSection({
    ...fold,
    titleKey: "editor.cost_entities",
    hintKey: "editor.cost_entities_hint",
    className: "costfold",
    rows: COST_KEYS.map((key) => ({
      key,
      labelKey: BADGE_ITEMS[costItemKey(key)].labelKey,
    })),
    map,
    hass,
    lang,
    onChange: (next) => onChange(next as CostEntities),
  });
}

/** One row per period: the map key and its catalog label key
 * ("month" of "sessions" → label.sessions_month). */
function mapRows(prefix: string, keys: readonly string[]): EntityMapRow[] {
  return keys.map((key) => ({ key, labelKey: `label.${prefix}_${key}` }));
}

/** Rows of the session own-sensor picker, in catalog order. */
export const SESSION_MAP_ROWS: readonly EntityMapRow[] = mapRows("sessions", [
  "today",
  "week",
  "month",
  "year",
  "7d",
  "30d",
  "365d",
  "total",
]);

/** Rows of the energy own-sensor picker, in catalog order. */
export const ENERGY_MAP_ROWS: readonly EntityMapRow[] = mapRows("energy", [
  "week",
  "month",
  "year",
  "7d",
  "30d",
  "365d",
  "total",
]);

/** Rows of the sauna time own-sensor picker, in catalog order. */
export const TIME_MAP_ROWS: readonly EntityMapRow[] = mapRows("time", [
  "today",
  "week",
  "month",
  "year",
  "7d",
  "30d",
  "365d",
  "total",
]);

/** The source the form shows: Harvia while none is set (auto-detect). */
export function shownSource(integration: string | undefined): string {
  return integration || "harvia_sauna";
}

/** The source keys of a form edit, applied to its patch: the shown Harvia is
 * not written while no source is set (absent means auto-detect, an explicit
 * Harvia is kept); a switch to manual seeds an (empty) entity map and drops
 * the device; a switch back drops the map. */
export function applySourceRules(
  patch: {
    integration?: string;
    device_id?: string;
    entity_map?: Record<string, string>;
  },
  value: { integration?: string },
  config: { integration?: string; entity_map?: Record<string, string> },
): void {
  const was = config.integration;
  if (patch.integration === "harvia_sauna" && was === undefined) {
    patch.integration = undefined;
  }
  if (value.integration === "manual" && was !== "manual") {
    patch.entity_map = config.entity_map ?? {};
    patch.device_id = undefined;
  } else if (
    value.integration &&
    value.integration !== "manual" &&
    was === "manual"
  ) {
    patch.entity_map = undefined;
  }
}

export interface ManualEntityMapOptions {
  map: Record<string, string>;
  hass?: Hass;
  lang: string;
  expanded: boolean;
  onToggle: (expanded: boolean) => void;
  /** The whole next map, on every check, uncheck and pick. */
  onChange: (next: Record<string, string>) => void;
}

/**
 * The manual source's entity map: one checkbox per kind the sauna may have,
 * and an entity picker for each checked one. Part of the source, so the
 * editors place it right under it, unfolded at first. A checked kind without
 * an entity is kept as an empty string.
 */
export function renderManualEntityMap(
  o: ManualEntityMapOptions,
): TemplateResult {
  const { map, lang } = o;
  const toggle = (key: string, checked: boolean): void => {
    const next = { ...map };
    if (checked) {
      if (!(key in next)) next[key] = "";
    } else {
      delete next[key];
    }
    o.onChange(next);
  };
  const pick = (key: string, entityId: string): void =>
    o.onChange({ ...map, [key]: entityId || "" });
  return renderPanel({
    title: t("editor.entity_map", lang),
    icon: "mdi:link-variant",
    expanded: o.expanded,
    onToggle: o.onToggle,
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
                  toggle(spec.key, (e.target as HTMLInputElement).checked)}
              />
              <span class="maplabel">${t(spec.labelKey, lang)}</span>
            </label>
            ${checked
              ? html`<ha-entity-picker
                  .hass=${o.hass}
                  .value=${map[spec.key] || ""}
                  .includeDomains=${spec.domains}
                  .allowCustomEntity=${true}
                  allow-custom-entity
                  aria-label=${t(spec.labelKey, lang)}
                  @value-changed=${(e: CustomEvent) =>
                    pick(spec.key, (e.detail as { value: string }).value)}
                ></ha-entity-picker>`
              : nothing}
          </div>`;
        })}
      </div>`,
  });
}

/** Row layout of the entity-map sections (and the manual entity map). */
export const entityMapStyles = css`
  .maprows {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .maprow {
    display: flex;
    align-items: center;
    gap: 12px;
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
  .mapcheck input {
    cursor: pointer;
  }
  .maplabel {
    width: 11em;
    flex-shrink: 0;
  }
  .mapcheck .maplabel {
    width: auto;
  }
  .maprow ha-entity-picker {
    flex: 1;
    min-width: 14em;
  }
`;
