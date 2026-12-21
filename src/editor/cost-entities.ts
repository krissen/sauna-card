// Entity-map pickers shared by the card and badge editors: one row per figure,
// in a nested panel that is folded until the user opens it. A period left empty is read from the
// total's recorder statistics.

import { css, html, type TemplateResult } from "lit";
import type { CostEntities, CostKey, Hass } from "../types";
import { COST_KEYS } from "../utils/costs";
import { BADGE_ITEMS, type BadgeItemKey } from "../status";
import { t } from "../i18n";
import { renderPanel } from "./panel";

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
