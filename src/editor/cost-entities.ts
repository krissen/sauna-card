// Cost sensor pickers shared by the card and badge editors: one row per cost
// figure, folded like the manual entity map. A period left empty is read from
// the total's recorder statistics by the card.

import { html, type TemplateResult } from "lit";
import type { CostEntities, CostKey, Hass } from "../types";
import { COST_KEYS } from "../utils/costs";
import { BADGE_ITEMS, type BadgeItemKey } from "../status";
import { t } from "../i18n";

/** The catalog item key for a cost figure ("month" → "cost_month"). */
export function costItemKey(key: CostKey): BadgeItemKey {
  return `cost_${key}` as BadgeItemKey;
}

/**
 * The foldable cost section. Emits the whole map on every change, with an
 * emptied row removed from it.
 */
export function renderCostEntities(
  hass: Hass | undefined,
  map: CostEntities,
  lang: string,
  onChange: (next: CostEntities) => void,
): TemplateResult {
  return html`<details class="section mapfold costfold" open>
    <summary>${t("editor.cost_entities", lang)}</summary>
    <div class="hint">${t("editor.cost_entities_hint", lang)}</div>
    <div class="maprows">
      ${COST_KEYS.map((key) => {
        const label = t(BADGE_ITEMS[costItemKey(key)].labelKey, lang);
        return html`<div class="maprow">
          <span class="maplabel">${label}</span>
          <ha-entity-picker
            .hass=${hass}
            .value=${map[key] ?? ""}
            .allowCustomEntity=${true}
            allow-custom-entity
            aria-label=${label}
            @value-changed=${(e: CustomEvent) => {
              const value = (e.detail as { value?: string }).value ?? "";
              const next = { ...map };
              if (value) next[key] = value;
              else delete next[key];
              onChange(next);
            }}
          ></ha-entity-picker>
        </div>`;
      })}
    </div>
  </details>`;
}
