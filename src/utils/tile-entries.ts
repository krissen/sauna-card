// Custom sensor entries in the tile lists: parsing, naming, icons and value
// formatting, shared by the card, the badge and the editors.

import { html, type TemplateResult } from "lit";
import type {
  CatalogTile,
  CustomTile,
  EmptyFallback,
  EmptyMode,
  Hass,
  HassEntityState,
  TileEntry,
} from "../types";
import { isBadgeItemKey, itemHasAlternative } from "../status";

/** States that hide an entity everywhere (a missing entity hides too). */
const HIDDEN_STATES = new Set(["unavailable", "unknown"]);

/** True for a usable custom entry: an object with a non-empty entity id. */
export function isCustomTile(v: unknown): v is CustomTile {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as CustomTile).entity === "string" &&
    (v as CustomTile).entity.length > 0
  );
}

/** True for a catalog row: an object with a non-empty item key. */
export function isCatalogTile(v: unknown): v is CatalogTile {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as CatalogTile).item === "string" &&
    (v as CatalogTile).item.length > 0
  );
}

/** A configured entry, or undefined when it is neither a non-empty string nor
 * a usable object row (a half-written row renders nothing). */
export function tileEntry(v: unknown): TileEntry | undefined {
  if (typeof v === "string") return v;
  if (isCatalogTile(v)) return v;
  return isCustomTile(v) ? v : undefined;
}

/** The catalog item a row shows, whatever its form (undefined for a custom
 * sensor). */
export function tileItemKey(e: unknown): string | undefined {
  if (typeof e === "string") return e;
  return isCatalogTile(e) ? e.item : undefined;
}

/** The row's own choice for having no value, when it is an object. */
export function tileEntryEmpty(e: TileEntry): EmptyMode | undefined {
  return typeof e === "string" ? undefined : e.empty;
}

/** The rule for a tile list or slot: an untouched default tries an
 * alternative and hides the rest; a saved one is the user's own and dashes
 * the rest. */
export function fallbackFor(saved: boolean): EmptyFallback {
  return saved ? "alternative" : "alternative-or-hide";
}

/** The mode a row shows without its own choice: its alternative when it has
 * one, else a dash in an own list and a hide in the default one. */
export function emptyModeFor(
  fallback: EmptyFallback,
  hasAlternative: boolean,
): EmptyMode {
  if (hasAlternative) return "alternative";
  return fallback === "alternative" ? "dash" : "hide";
}

/** A stable key for the editor's list (the index keeps duplicates apart). */
export function tileEntryKey(e: TileEntry, i: number): string {
  if (typeof e === "string") return e;
  return isCatalogTile(e) ? `item:${e.item}:${i}` : `entity:${e.entity}:${i}`;
}

/**
 * The entity's state, or undefined when it is missing, unavailable or unknown.
 * Every other state is shown, including text and a real 0.
 */
export function visibleEntityState(
  hass: Hass | undefined,
  entity: string | undefined,
): HassEntityState | undefined {
  const st = entity ? hass?.states[entity] : undefined;
  return st && !HIDDEN_STATES.has(st.state) ? st : undefined;
}

/** The state as Home Assistant formats it (falling back to state + unit). */
export function formatEntityState(
  hass: Hass | undefined,
  st: HassEntityState,
): string {
  if (typeof hass?.formatEntityState === "function") {
    try {
      return hass.formatEntityState(st);
    } catch {
      // Fall through to the plain form rather than break the card.
    }
  }
  const unit = st.attributes?.unit_of_measurement;
  return typeof unit === "string" && unit ? `${st.state} ${unit}` : st.state;
}

/** name, else friendly_name, else entity_id. */
export function entityDisplayName(
  hass: Hass | undefined,
  entry: CustomTile,
): string {
  const friendly = hass?.states[entry.entity]?.attributes?.friendly_name;
  return (
    entry.name || (typeof friendly === "string" && friendly) || entry.entity
  );
}

/** Whether Home Assistant's own icon element is available (it knows the
 * entity's default icon by domain and device class). */
export function hasStateIcon(): boolean {
  return (
    typeof customElements !== "undefined" &&
    customElements.get("ha-state-icon") !== undefined
  );
}

/**
 * The icon to show: the entry's own, else Home Assistant's own icon for the
 * entity when its element can be used, else the entity's icon attribute, else
 * a neutral icon.
 */
export function entityIcon(
  hass: Hass | undefined,
  entry: CustomTile,
  st?: HassEntityState,
): string | TemplateResult {
  if (entry.icon) return entry.icon;
  if (st && hasStateIcon()) {
    return html`<ha-state-icon .hass=${hass} .stateObj=${st}></ha-state-icon>`;
  }
  const attr = st?.attributes?.icon;
  if (typeof attr === "string" && attr) return attr;
  return "mdi:eye";
}

/** A plain object (not an array, class instance or null). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Validate one configured entry, throwing a `<prefix>: "where" ...` error in
 * the style of the other config errors. Callers first skip a null entry, which
 * has always meant "empty"; anything else must be a string or an object with
 * exactly one of item or entity, and an `empty` choice that exists for it.
 */
export function validateTileEntry(
  entry: unknown,
  where: string,
  prefix: string,
): void {
  if (typeof entry === "string") return;
  if (!isPlainObject(entry)) {
    throw new Error(
      `${prefix}: "${where}" must be a string or an object with an item or entity`,
    );
  }
  const item = entry.item;
  const entity = entry.entity;
  if ((item === undefined) === (entity === undefined)) {
    throw new Error(
      `${prefix}: "${where}" must have exactly one of item or entity`,
    );
  }
  if (item !== undefined) {
    if (typeof item !== "string" || !item) {
      throw new Error(`${prefix}: "${where}.item" must be a non-empty string`);
    }
    if (!isBadgeItemKey(item)) {
      throw new Error(
        `${prefix}: "${where}.item" is not a catalog item: "${item}"`,
      );
    }
  } else {
    if (typeof entity !== "string" || !entity) {
      throw new Error(
        `${prefix}: "${where}.entity" must be a non-empty string`,
      );
    }
    for (const key of ["name", "icon"]) {
      const v = entry[key];
      if (v !== undefined && typeof v !== "string") {
        throw new Error(`${prefix}: "${where}.${key}" must be a string`);
      }
    }
  }
  const empty = entry.empty;
  if (empty === undefined) return;
  if (empty !== "alternative" && empty !== "dash" && empty !== "hide") {
    throw new Error(
      `${prefix}: "${where}.empty" must be alternative, dash or hide`,
    );
  }
  if (
    empty === "alternative" &&
    !(typeof item === "string" && itemHasAlternative(item))
  ) {
    throw new Error(
      `${prefix}: "${where}.empty" is alternative, but this row has no alternative value`,
    );
  }
}

/** Render an icon string as an ha-icon; an HA icon element is passed through. */
export function iconTemplate(icon: string | TemplateResult): TemplateResult {
  return typeof icon === "string"
    ? html`<ha-icon icon=${icon}></ha-icon>`
    : icon;
}
